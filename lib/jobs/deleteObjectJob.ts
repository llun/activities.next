import { Span } from '@opentelemetry/api'

import { NOTE_ACTIVITY_CONTEXT } from '@/lib/activities/noteContext'
import { Database } from '@/lib/database/types'
import {
  getForwardActivityJobMessages,
  getForwardingTargetLocalActorIds,
  groupForwardingTargets,
  resolveForwardingInboxes,
  shouldForwardActivity
} from '@/lib/services/federation/forwardingDelivery'
import { forwardToNoOneWhenFederationPolicyUnavailable } from '@/lib/services/federation/policyUnavailable'
import { getQueue } from '@/lib/services/queue'
import { JobMessage } from '@/lib/services/queue/type'
import { Announce, Tombstone } from '@/lib/types/activitypub'
import { DeleteAction } from '@/lib/types/activitypub/activities'
import { getOriginalStatus } from '@/lib/types/domain/status'
import {
  normalizeActivityPubAnnounce,
  normalizeActorId
} from '@/lib/utils/activitypub'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { withSpan } from '@/lib/utils/trace'

import { createJobHandle } from './createJobHandle'
import { DELETE_OBJECT_JOB_NAME } from './names'
import { actorMatchesVerifiedSender } from './verifiedSender'

// Undefined intentionally preserves unscoped deletes for legacy queued messages.
const getVerifiedSenderActorId = (actorId?: string) =>
  normalizeActorId(actorId) ?? undefined

const isAnnounceType = (type: unknown): boolean =>
  Array.isArray(type) ? type.includes('Announce') : type === 'Announce'

// Extract a possible stamp uri from the Delete object (a bare id string or an
// object with an id, e.g. a Tombstone/QuoteAuthorization).
const getStampUri = (data: unknown): string | null => {
  if (typeof data === 'string') return data
  if (
    data &&
    typeof data === 'object' &&
    typeof (data as { id?: unknown }).id === 'string'
  ) {
    return (data as { id: string }).id
  }
  return null
}

// Deletes a remote status named by a Delete, scoped to the verified sender,
// and fans the Delete out to local followers when inbox forwarding applies.
const deleteStatusFromTombstone = async (
  database: Database,
  message: JobMessage,
  span: Span,
  tombStone: Tombstone,
  existingStatus: Awaited<ReturnType<Database['getStatus']>>
) => {
  span.setAttribute('statusId', tombStone.id)

  // Outbound Inbox Forwarding (W3C ActivityPub §7.1.2):
  // Fan out verified public delete of replies and mentions of local users to their followers.
  if (
    existingStatus &&
    shouldForwardActivity({
      message,
      authorActorId: existingStatus.actorId,
      activityId: tombStone.id,
      to: existingStatus.to,
      cc: existingStatus.cc
    })
  ) {
    const targetLocalActorIds = await getForwardingTargetLocalActorIds({
      database,
      inReplyTo: 'reply' in existingStatus ? existingStatus.reply : undefined,
      tags: 'tags' in existingStatus ? existingStatus.tags : undefined,
      to: existingStatus.to,
      cc: existingStatus.cc
    })

    for (const group of await groupForwardingTargets(
      database,
      targetLocalActorIds
    )) {
      const inboxes = await resolveForwardingInboxes({
        database,
        targetLocalActorIds: group.targetLocalActorIds,
        authorActorId: existingStatus.actorId,
        to: existingStatus.to,
        cc: existingStatus.cc
      }).catch(forwardToNoOneWhenFederationPolicyUnavailable)

      if (inboxes.length > 0) {
        const deleteActivity = {
          '@context': NOTE_ACTIVITY_CONTEXT,
          id: `${tombStone.id}#delete`,
          type: DeleteAction,
          actor: existingStatus.actorId,
          to: existingStatus.to,
          cc: existingStatus.cc,
          object: tombStone
        }

        for (const forwardMessage of getForwardActivityJobMessages({
          id: `${getHashFromString(tombStone.id)}#forward-delete${group.idSuffix}`,
          activity: deleteActivity,
          inboxes,
          localActorId: group.targetLocalActorIds[0],
          signingDomain: group.signingDomain
        })) {
          await getQueue().publish(forwardMessage)
        }
      }
    }
  }

  await database.deleteStatus({
    statusId: tombStone.id,
    actorId: getVerifiedSenderActorId(message.verifiedSenderActorId)
  })
}

export const deleteObjectJob = createJobHandle(
  DELETE_OBJECT_JOB_NAME,
  async (database, message) => {
    await withSpan('job', 'deleteObject', {}, async (span) => {
      const data = message.data

      // FEP-044f revocation: a Delete of a QuoteAuthorization stamp revokes the
      // quote. Match the deleted object against a stored stamp uri and require
      // the revoker to be the quoted status's own author (the party that issued
      // the stamp). Host equality is not enough on a multi-user instance — a
      // co-resident of the quoted author would otherwise be able to revoke
      // someone else's authorized quote — so resolve the exact author and fail
      // closed if it cannot be resolved.
      //
      // This branch is purely ADDITIVE: it never returns, on either outcome. A
      // stored `authorizationUri` is remote-supplied and only ever same-host
      // checked, so an id naming a real actor or status CAN sit in that column
      // — planted, or a peer simply echoing the quoted status in an Accept's
      // `result`. Consuming the activity here would swallow that object's own
      // legitimate Delete forever, and no retry could ever get past it. Falling
      // through costs nothing: a genuine stamp uri names no actor or status, so
      // every path below is a no-op for it, and each is independently scoped to
      // the verified sender.
      // Set when this Delete really was a quote revocation. The fall-through
      // below must still RUN — a planted id names a real actor or status that
      // deserves its delete — while the two paths a legitimate revocation
      // actually reaches must not REPORT it as junk: the string path (where the
      // value compared IS the stamp uri, so a mismatch is structurally
      // guaranteed) and the terminal branch (where the FEP-044f object shape
      // parses as neither Tombstone nor Announce). This is NOT a blanket rule:
      // the Announce branch deliberately still reports — see its own comment —
      // because no legitimate revocation shape can reach it.
      let revokedQuote = false
      const stampUri = getStampUri(data)
      if (stampUri) {
        const edge = await database.getStatusQuoteByAuthorizationUri({
          authorizationUri: stampUri
        })
        if (edge) {
          const verifiedSenderActorId = message.verifiedSenderActorId
          const quotedStatus = verifiedSenderActorId
            ? await database.getStatus({
                statusId: edge.quotedStatusId,
                withReplies: false
              })
            : null
          const quotedAuthorId = quotedStatus
            ? getOriginalStatus(quotedStatus).actorId
            : null
          if (
            verifiedSenderActorId &&
            quotedAuthorId &&
            normalizeActorId(verifiedSenderActorId) ===
              normalizeActorId(quotedAuthorId)
          ) {
            await database.updateStatusQuoteState({
              statusId: edge.statusId,
              state: 'revoked'
            })
            span.setAttribute('revokedQuoteStatusId', edge.statusId)
            revokedQuote = true
          } else {
            span.setAttribute('quoteRevocationSenderMismatch', true)
          }
        }
      }

      // Mastodon names the target by id whatever shape `object` has (a bare
      // id, or an embedded object of any type), and an id equal to the Delete's
      // actor is that actor's account delete. So the verified sender is checked
      // first; any other id is looked up as a status. Pleroma/Akkoma,
      // GoToSocial and Lemmy send a bare post id. The status delete stays
      // scoped to the verified sender, so naming someone else's status deletes
      // nothing.
      const deleteById = async (id: string, tombStone?: Tombstone) => {
        // A message without a verified sender (only legacy queued ones) keeps
        // its old order: status first, then the actor delete.
        if (
          message.verifiedSenderActorId &&
          actorMatchesVerifiedSender(id, message)
        ) {
          span.setAttribute('actorId', id)
          await database.deleteActor({ actorId: id })
          return
        }

        const existingStatus = await database.getStatus({
          statusId: id,
          withReplies: false
        })
        if (existingStatus) {
          const sender = message.verifiedSenderActorId
          if (
            sender &&
            normalizeActorId(sender) !==
              normalizeActorId(existingStatus.actorId)
          ) {
            // Someone tried to delete a status they do not own; the scoped
            // delete below removes nothing.
            span.setAttribute('senderMismatch', true)
          }
          await deleteStatusFromTombstone(
            database,
            message,
            span,
            tombStone ?? { type: 'Tombstone', id },
            existingStatus
          )
          return
        }

        if (!message.verifiedSenderActorId) {
          span.setAttribute('actorId', id)
          await database.deleteActor({ actorId: id })
          return
        }

        // `getStatus` finds nothing for a row whose original is gone (an
        // orphan Announce), so the sender-scoped delete still runs: it removes
        // that sender's own row and nothing else, and does nothing for an
        // unknown id.
        await database.deleteStatus({
          statusId: id,
          actorId: getVerifiedSenderActorId(message.verifiedSenderActorId)
        })
        // Not found is not a mismatch. After a quote revocation the id is the
        // stamp uri, so this not-found path suppresses `objectNotFound`.
        if (!revokedQuote) span.setAttribute('objectNotFound', true)
      }

      if (typeof data === 'string') {
        await deleteById(data)
        return
      }

      const tombStoneResult = Tombstone.safeParse(data)
      if (tombStoneResult.success) {
        const tombStone = tombStoneResult.data
        // Mastodon treats a Tombstone like any other embedded object: its id
        // names a status, or the sender's own account. That needs a verified
        // sender; a legacy queued message without one keeps its old
        // status-only delete.
        if (message.verifiedSenderActorId) {
          await deleteById(tombStone.id, tombStone)
          return
        }
        await deleteStatusFromTombstone(
          database,
          message,
          span,
          tombStone,
          await database.getStatus({
            statusId: tombStone.id,
            withReplies: false
          })
        )
        return
      }

      const announceResult = Announce.safeParse(
        normalizeActivityPubAnnounce(data)
      )
      if (announceResult.success) {
        const announce = announceResult.data
        if (!actorMatchesVerifiedSender(announce.actor, message)) {
          // Reported unconditionally, unlike the string path above: an Announce
          // is a boost and never a stamp, so no legitimate revocation shape
          // reaches here. Arriving with `revokedQuote` set means someone stored
          // a third party's Announce id as an authorizationUri and is now
          // deleting an object they do not own — precisely the case the
          // attribute exists to surface.
          span.setAttribute('senderMismatch', true)
          return
        }

        span.setAttribute('statusId', announce.id)
        await database.deleteStatus({
          statusId: announce.id,
          actorId: getVerifiedSenderActorId(message.verifiedSenderActorId)
        })
        return
      }

      // Any other embedded object with a string `id` (a full Note or Page, an
      // actor, or a type we do not know, such as BookWyrm's) is handled by its
      // id exactly like a bare id, as Mastodon does. Two exclusions: an
      // Announce (Undo(Announce) is routed to this job and must never delete an
      // account or a status by id), and a message with no verified sender (only
      // legacy queued messages), which must not reach the actor delete or an
      // unscoped status delete through this newer path.
      if (
        message.verifiedSenderActorId &&
        data &&
        typeof data === 'object' &&
        !isAnnounceType((data as { type?: unknown }).type) &&
        typeof (data as { id?: unknown }).id === 'string' &&
        (data as { id: string }).id
      ) {
        await deleteById((data as { id: string }).id)
        return
      }

      // A revocation that reached here is not invalid data: the FEP-044f shape
      // `{ id, type: 'QuoteAuthorization' }` — what our own sendQuoteRevoke
      // emits — is neither a Tombstone nor an Announce, so without this every
      // successful revocation would record an exception on its span and read as
      // a job failure in tracing.
      if (revokedQuote) return
      span.recordException(new Error('Invalid data'))
      span.setAttribute('data', JSON.stringify(data))
    })
  }
)
