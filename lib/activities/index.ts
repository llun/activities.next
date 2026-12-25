import { Span } from '@opentelemetry/api'
import crypto from 'crypto'

import { AcceptFollow } from '@/lib/activities/acceptFollow'
import { isActivityPubDocumentResponse } from '@/lib/activities/activityPubResponse'
import { AnnounceStatus } from '@/lib/activities/announceStatus'
import { BlockRequest } from '@/lib/activities/blockAction'
import { CreateStatus } from '@/lib/activities/createStatus'
import { DeleteStatus } from '@/lib/activities/deleteStatus'
import { DeleteUser } from '@/lib/activities/deleteUser'
import { FlagRequest } from '@/lib/activities/flagAction'
import { FollowRequest } from '@/lib/activities/followAction'
import { getActorPerson } from '@/lib/activities/getActorPerson'
import { compactActivityPub } from '@/lib/activities/jsonld'
import { LikeStatus } from '@/lib/activities/likeAction'
import { BaseNote } from '@/lib/activities/note'
import { NOTE_ACTIVITY_CONTEXT } from '@/lib/activities/noteContext'
import { QUOTE_ACTIVITY_CONTEXT } from '@/lib/activities/quoteContext'
import {
  REACTION_CONTEXT,
  ReactionActivity,
  UndoReactionActivity,
  getReactionContent,
  getReactionEmojiTag,
  reactionActivityId
} from '@/lib/activities/reactionActivity'
import { RejectFollow } from '@/lib/activities/rejectFollow'
import {
  ERR_BLUESKY_HOST_REFUSED,
  signedActivityPubRequest
} from '@/lib/activities/signedRequest'
import { UndoBlock } from '@/lib/activities/undoBlock'
import { UndoFollow } from '@/lib/activities/undoFollow'
import { UndoLike } from '@/lib/activities/undoLike'
import { UndoStatus } from '@/lib/activities/undoStatus'
import { UpdateStatus } from '@/lib/activities/updateStatus'
import { DELIVER_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import { getDeliveryJobId } from '@/lib/services/federation/enqueueDeliveries'
import { getQueue } from '@/lib/services/queue'
import { Note } from '@/lib/types/activitypub'
import {
  AnnounceAction,
  CreateAction,
  DeleteAction,
  UndoAction,
  UpdateAction
} from '@/lib/types/activitypub/activities'
import { Actor } from '@/lib/types/domain/actor'
import { Block as DomainBlock } from '@/lib/types/domain/block'
import { CustomEmojiData } from '@/lib/types/domain/customEmoji'
import { Follow } from '@/lib/types/domain/follow'
import { Relay } from '@/lib/types/domain/relay'
import {
  Status,
  StatusAnnounce,
  StatusPoll,
  StatusType,
  getOriginalStatus,
  isBlueskyStatus
} from '@/lib/types/domain/status'
import {
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_URL
} from '@/lib/utils/activitystream'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { getISOTimeUTC } from '@/lib/utils/getISOTimeUTC'
import { getNoteFromStatus } from '@/lib/utils/getNoteFromStatus'
import { logger } from '@/lib/utils/logger'
import { RequestOptions } from '@/lib/utils/request'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { withSpan } from '@/lib/utils/trace'

interface PostActivityToInboxParams {
  span: Span
  inbox: string
  currentActor: Actor
  activity: object
  logPrefix: string
  silenceTimeout?: boolean
  recordOnlyErrorOnSpan?: boolean
  requestOptions?: Pick<RequestOptions, 'responseTimeout' | 'numberOfRetry'>
}

/**
 * Signs and POSTs an ActivityPub activity to a target inbox with the shared
 * error handling used by every send helper. For fire-and-forget deliveries,
 * `silenceTimeout` records an ETIMEDOUT only as a span attribute; all other
 * failures are recorded on the span and logged under the caller's `[logPrefix]`.
 * Returns the HTTP status code, or `undefined` when the request threw.
 */
const postActivityToInbox = async ({
  span,
  inbox,
  currentActor,
  activity,
  logPrefix,
  silenceTimeout = false,
  recordOnlyErrorOnSpan = false,
  requestOptions
}: PostActivityToInboxParams): Promise<number | undefined> => {
  const method = 'POST'
  try {
    const { statusCode } = await signedActivityPubRequest({
      actor: currentActor,
      method,
      persistScheme: true,
      url: inbox,
      body: JSON.stringify(activity),
      requestOptions
    })
    return statusCode
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException | null | undefined
    if (silenceTimeout && nodeError?.code === 'ETIMEDOUT') {
      span.setAttribute('timeout', true)
      return undefined
    }

    // Normalize non-Error throws so recording/logging can't itself throw.
    const exception = error instanceof Error ? error : new Error(String(error))
    span.recordException(exception)
    if (!recordOnlyErrorOnSpan) {
      logger.error(`[${logPrefix}] ${exception.message}`)
    }
    return undefined
  }
}

const isAcceptedStatusCode = (statusCode?: number): boolean =>
  statusCode !== undefined && statusCode >= 200 && statusCode < 300

interface GetNoteParams {
  statusId: string
  signingActor?: Actor
}
export const getNote = async ({
  statusId,
  signingActor
}: GetNoteParams): Promise<BaseNote | null> =>
  isBlueskyId(statusId)
    ? // Bluesky posts are never ActivityPub notes: no request.
      null
    : withSpan('activity', 'getNote', { statusId }, async (span) => {
        try {
          const response = await signedActivityPubRequest({
            actor: signingActor,
            method: 'GET',
            url: statusId,
            // Callers authenticate the note by the origin it was fetched from:
            // the paths that store it check its `id` against `statusId`, and its
            // `attributedTo` against that id's origin (the boost, relay and
            // forward paths do the latter once, in
            // `dispatchCreateNoteOrPollJob`). A hop onto another host would let
            // that host answer for this one, so an open redirect on the claimed
            // origin must not be followed.
            requestOptions: { allowCrossHostRedirects: false }
          })
          if (!isActivityPubDocumentResponse(response, statusId)) return null
          // Canonicalise the fetched note via JSON-LD compaction so every caller
          // (including boosted-note resolution) gets a predictable shape.
          return compactActivityPub(JSON.parse(response.body))
        } catch (error) {
          const nodeError = error as NodeJS.ErrnoException
          if (nodeError.code === ERR_BLUESKY_HOST_REFUSED) {
            return null
          }
          if (nodeError.code === 'ETIMEDOUT') {
            span.setAttribute('timeout', true)
            return null
          }
          if (nodeError.code === 'ERR_CROSS_HOST_REDIRECT') {
            span.setAttribute('crossHostRedirect', true)
            logger.warn({
              message: 'Refusing a note fetch that redirects to another host',
              statusId
            })
            return null
          }

          span.recordException(nodeError)
          // A remote that cannot be reached answers null like a missing note;
          // the error object goes with it, since some (an AggregateError from
          // a failed connect) have an empty message.
          logger.warn({
            message: 'Failed to fetch a remote note',
            statusId,
            err: toLoggableError(error)
          })
          return null
        }
      })

interface SendNoteParams {
  currentActor: Actor
  inbox: string
  note: Note
}
export const sendNote = async ({ currentActor, inbox, note }: SendNoteParams) =>
  withSpan(
    'activity',
    'sendNote',
    {
      actorId: currentActor.id,
      inbox
    },
    async (span) => {
      const activity: CreateStatus = {
        // FEP-044f terms ride on every note, and so do the attachment and tag
        // ones — see docs/mastodon-api-compatibility.md, ActivityPub & JSON-LD.
        '@context': NOTE_ACTIVITY_CONTEXT,
        id: note.id,
        type: CreateAction,
        actor: note.attributedTo,
        published: note.published,
        to: note.to,
        cc: note.cc,
        object: note
      }
      await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'sendNote',
        silenceTimeout: true
      })
    }
  )

export interface BuildUpdateNoteActivityParams {
  status: Status
  // FEP-1b12 community actor id the note belongs to
  audience?: string | null
  updatedAtMs?: number
}

export const buildUpdateNoteActivity = ({
  status,
  audience,
  updatedAtMs = Date.now()
}: BuildUpdateNoteActivityParams): UpdateStatus | null => {
  const note = getNoteFromStatus(status, { includeUpdated: true, audience })
  if (!note) {
    return null
  }

  return {
    // Also the activity that re-federates a note once its quote is
    // approved, so dropping the terms here hides the approval from the
    // receiver.
    '@context': NOTE_ACTIVITY_CONTEXT,
    id: `${note.id}#updates/${updatedAtMs}`,
    type: UpdateAction,
    actor: note.attributedTo,
    published: getISOTimeUTC(status.updatedAt),
    to: note.to,
    cc: note.cc,
    ...(audience ? { audience } : null),
    object: note
  }
}

interface SendUpdateNoteParams {
  currentActor: Actor
  inbox: string
  status: Status
  // FEP-1b12 community actor id the note belongs to
  audience?: string | null
}
export const sendUpdateNote = async ({
  currentActor,
  inbox,
  status,
  audience
}: SendUpdateNoteParams) =>
  withSpan(
    'activity',
    'sendUpdateNote',
    {
      actorId: currentActor.id,
      inbox
    },
    async (span) => {
      const activity = buildUpdateNoteActivity({ status, audience })
      if (!activity) {
        return
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'sendUpdateNote',
        silenceTimeout: true,
        recordOnlyErrorOnSpan: true
      })
      if (statusCode !== undefined && !isAcceptedStatusCode(statusCode)) {
        const error = new Error(`Failed to update note: HTTP ${statusCode}`)
        span.recordException(error)
        span.setAttribute('http.status_code', statusCode)
        throw error
      }
    }
  )

interface SendQuoteRequestParams {
  currentActor: Actor
  inbox: string
  // The QuoteRequest activity id (we mint `${quotingStatusId}#quote-request`).
  quoteRequestId: string
  // The quoted status id (the `object` of the request).
  quotedStatusId: string
  // The quoting note (the `instrument`).
  instrument: Note
}
export const sendQuoteRequest = async ({
  currentActor,
  inbox,
  quoteRequestId,
  quotedStatusId,
  instrument
}: SendQuoteRequestParams) =>
  withSpan(
    'activity',
    'sendQuoteRequest',
    { actorId: currentActor.id, inbox },
    async (span) => {
      const activity = {
        // The Note context, not the quote-only one: `instrument` is a whole
        // Note built by `getNoteFromStatus`, so it carries the attachment and
        // tag terms too. The Accept/Reject/Delete below echo only ids.
        '@context': NOTE_ACTIVITY_CONTEXT,
        id: quoteRequestId,
        type: 'QuoteRequest',
        actor: currentActor.id,
        object: quotedStatusId,
        instrument
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'sendQuoteRequest',
        silenceTimeout: true
      })
      return statusCode
    }
  )

interface SendQuoteAcceptParams {
  currentActor: Actor
  inbox: string
  // The QuoteRequest we received (echoed back as the Accept `object`).
  quoteRequest: object
  // The hosted QuoteAuthorization stamp id (the Accept `result`).
  stampId: string
}
export const sendQuoteAccept = async ({
  currentActor,
  inbox,
  quoteRequest,
  stampId
}: SendQuoteAcceptParams) =>
  withSpan(
    'activity',
    'sendQuoteAccept',
    { actorId: currentActor.id, inbox },
    async (span) => {
      const activity = {
        '@context': QUOTE_ACTIVITY_CONTEXT,
        id: `${stampId}#accept`,
        type: 'Accept',
        actor: currentActor.id,
        object: quoteRequest,
        result: stampId
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'sendQuoteAccept',
        silenceTimeout: true
      })
      return statusCode
    }
  )

interface SendQuoteRejectParams {
  currentActor: Actor
  inbox: string
  // The QuoteRequest we received (echoed back as the Reject `object`).
  quoteRequest: { id: string; [key: string]: unknown }
}
export const sendQuoteReject = async ({
  currentActor,
  inbox,
  quoteRequest
}: SendQuoteRejectParams) =>
  withSpan(
    'activity',
    'sendQuoteReject',
    { actorId: currentActor.id, inbox },
    async (span) => {
      const activity = {
        '@context': QUOTE_ACTIVITY_CONTEXT,
        id: `${quoteRequest.id}#reject`,
        type: 'Reject',
        actor: currentActor.id,
        object: quoteRequest
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'sendQuoteReject',
        silenceTimeout: true
      })
      return statusCode
    }
  )

interface SendQuoteRevokeParams {
  currentActor: Actor
  inbox: string
  // The hosted QuoteAuthorization stamp id being revoked.
  stampId: string
}
export const sendQuoteRevoke = async ({
  currentActor,
  inbox,
  stampId
}: SendQuoteRevokeParams) =>
  withSpan(
    'activity',
    'sendQuoteRevoke',
    { actorId: currentActor.id, inbox },
    async (span) => {
      // FEP-044f revocation is a Delete of the QuoteAuthorization stamp. The
      // receiver matches it by stamp id and requires the sender to be the
      // stamp's issuer (the quoted author), so we sign as currentActor.
      const activity = {
        '@context': QUOTE_ACTIVITY_CONTEXT,
        id: `${stampId}#delete`,
        type: 'Delete',
        actor: currentActor.id,
        object: { id: stampId, type: 'QuoteAuthorization' }
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'sendQuoteRevoke',
        silenceTimeout: true
      })
      return statusCode
    }
  )

export const buildAnnounceActivity = ({
  status
}: {
  status: Status
}): AnnounceStatus | null => {
  if (status.type !== StatusType.enum.Announce || isBlueskyStatus(status)) {
    return null
  }

  return {
    '@context': ACTIVITY_STREAM_URL,
    id: `${status.id}/activity`,
    type: AnnounceAction,
    actor: status.actorId,
    published: getISOTimeUTC(status.createdAt),
    to: status.to,
    cc: status.cc,
    object: status.originalStatus.id
  }
}

interface SendAnnounceParams {
  currentActor: Actor
  inbox: string
  status: Status
}
export const sendAnnounce = async ({
  currentActor,
  inbox,
  status
}: SendAnnounceParams) =>
  withSpan(
    'activity',
    'sendAnnounce',
    {
      actorId: currentActor.id,
      inbox
    },
    async (span) => {
      const activity = buildAnnounceActivity({ status })
      if (!activity) {
        return null
      }

      await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'sendAnnounce',
        silenceTimeout: true
      })
    }
  )

export interface BuildDeleteStatusActivityParams {
  actorId: string
  statusId: string
  to?: string[]
  cc?: string[]
}

export const buildDeleteStatusActivity = ({
  actorId,
  statusId,
  to,
  cc
}: BuildDeleteStatusActivityParams): DeleteStatus => ({
  '@context': ACTIVITY_STREAM_URL,
  id: `${statusId}#delete`,
  type: DeleteAction,
  actor: actorId,
  to: to ?? [ACTIVITY_STREAM_PUBLIC],
  ...(cc ? { cc } : {}),
  object: {
    id: statusId,
    type: 'Tombstone'
  }
})

interface DeleteStatusParams {
  currentActor: Actor
  inbox: string
  statusId: string
  to?: string[]
  cc?: string[]
}
export const deleteStatus = async ({
  currentActor,
  inbox,
  statusId,
  to,
  cc
}: DeleteStatusParams) =>
  withSpan(
    'activity',
    'deleteStatus',
    {
      actorId: currentActor.id,
      inbox
    },
    async (span) => {
      const activity = buildDeleteStatusActivity({
        actorId: currentActor.id,
        statusId,
        to,
        cc
      })
      await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'deleteStatus',
        silenceTimeout: true
      })
    }
  )

interface DeleteActorParams {
  currentActor: Actor
  inbox: string
}
// Account deletion (a Delete whose object is the actor's own id). Sent while
// the actor row, and so its signing key, still exists: the job that calls this
// deletes the row straight afterwards, so there is no later retry to queue.
// Returns whether the inbox accepted it.
const DELETE_ACTOR_REQUEST_TIMEOUT_MS = 5_000

export const deleteActor = async ({ currentActor, inbox }: DeleteActorParams) =>
  withSpan(
    'activity',
    'deleteActor',
    {
      actorId: currentActor.id,
      inbox
    },
    async (span) => {
      const activity: DeleteUser = {
        '@context': ACTIVITY_STREAM_URL,
        id: `${currentActor.id}#delete`,
        type: DeleteAction,
        actor: currentActor.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        object: currentActor.id
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'deleteActor',
        silenceTimeout: true,
        recordOnlyErrorOnSpan: true,
        // Sent from inside the delete job, which a hosted queue cuts off at
        // its deadline, so a slow inbox gets a short timeout. The request
        // layer never retries a POST; `numberOfRetry: 0` only keeps it so.
        requestOptions: {
          responseTimeout: DELETE_ACTOR_REQUEST_TIMEOUT_MS,
          numberOfRetry: 0
        }
      })
      return isAcceptedStatusCode(statusCode)
    }
  )

// Exactly the fields the Undo activity below is built from. Narrowed from
// StatusAnnounce so SendUndoAnnounceJob can pass data captured before the
// Announce row was hard-deleted, rather than a Status it can no longer load.
export type UndoAnnounceTarget = Pick<
  StatusAnnounce,
  'id' | 'actorId' | 'createdAt' | 'to' | 'cc'
> & {
  originalStatus: Pick<Status, 'id'>
}

export const buildUndoAnnounceActivity = ({
  actorId,
  announce
}: {
  actorId: string
  announce: UndoAnnounceTarget
}): UndoStatus => ({
  '@context': ACTIVITY_STREAM_URL,
  id: `${announce.id}#undo`,
  type: UndoAction,
  actor: actorId,
  to: [ACTIVITY_STREAM_PUBLIC],
  object: {
    id: `${announce.id}/activity`,
    type: AnnounceAction,
    actor: announce.actorId,
    published: getISOTimeUTC(announce.createdAt),
    to: announce.to,
    cc: announce.cc,
    object: announce.originalStatus.id
  }
})

interface UndoAnnounceParams {
  currentActor: Actor
  inbox: string
  announce: UndoAnnounceTarget
}
export const undoAnnounce = async ({
  currentActor,
  inbox,
  announce
}: UndoAnnounceParams) =>
  withSpan(
    'activity',
    'undoAnnounce',
    {
      actorId: currentActor.id,
      inbox
    },
    async (span) => {
      const activity = buildUndoAnnounceActivity({
        actorId: currentActor.id,
        announce
      })
      await postActivityToInbox({
        span,
        inbox,
        currentActor,
        activity,
        logPrefix: 'undoAnnounce',
        silenceTimeout: true
      })
    }
  )

export const follow = async (
  id: string,
  currentActor: Actor,
  targetActorId: string,
  signingActor?: Actor
) =>
  withSpan(
    'activity',
    'follow',
    {
      id,
      actorId: currentActor.id,
      targetActorId
    },
    async (span) => {
      if (isBlueskyId(targetActorId)) return false
      const activity: FollowRequest = {
        '@context': ACTIVITY_STREAM_URL,
        id: `https://${currentActor.domain}/${id}`,
        type: 'Follow',
        actor: currentActor.id,
        object: targetActorId
      }
      const person = await getActorPerson({
        actorId: targetActorId,
        signingActor
      })
      const targetInbox = person?.inbox
      if (!targetInbox) {
        return false
      }

      const statusCode = await postActivityToInbox({
        span,
        inbox: targetInbox,
        currentActor,
        activity,
        logPrefix: 'follow'
      })
      return isAcceptedStatusCode(statusCode)
    }
  )

export const unfollow = async (
  currentActor: Actor,
  follow: Follow,
  signingActor?: Actor
) =>
  withSpan(
    'activity',
    'unfollow',
    {
      actorId: currentActor.id,
      follow: follow.id
    },
    async (span) => {
      if (isBlueskyId(follow.targetActorId)) return false
      const activity: UndoFollow = {
        '@context': ACTIVITY_STREAM_URL,
        id: `${currentActor.id}#follows/${follow.id}/undo`,
        type: 'Undo',
        actor: currentActor.id,
        object: {
          id: `https://${currentActor.domain}/${follow.id}`,
          type: 'Follow',
          actor: follow.actorId,
          object: follow.targetActorId
        }
      }

      const person = await getActorPerson({
        actorId: follow.targetActorId,
        signingActor
      })
      const targetInbox = person?.inbox ?? `${follow.targetActorId}/inbox`

      const statusCode = await postActivityToInbox({
        span,
        inbox: targetInbox,
        currentActor,
        activity,
        logPrefix: 'unfollow'
      })
      return isAcceptedStatusCode(statusCode)
    }
  )

// Subscribe to a relay: send a Follow whose object is the ActivityStreams
// Public collection (the LitePub convention) to the relay's inbox, signed by
// the instance/federation signing actor. Returns the generated Follow id (to
// persist so the relay's Accept can be matched back) and whether the relay
// inbox accepted delivery (any 2xx). The relay confirms the subscription
// asynchronously with its own Accept.
export const followRelay = async (
  relay: Relay,
  signingActor: Actor
): Promise<{ followActivityId: string; ok: boolean }> =>
  withSpan(
    'activity',
    'followRelay',
    { relayId: relay.id, inbox: relay.inboxUrl },
    async (span) => {
      const followActivityId = `https://${signingActor.domain}/${crypto.randomUUID()}`
      const activity: FollowRequest = {
        '@context': ACTIVITY_STREAM_URL,
        id: followActivityId,
        type: 'Follow',
        actor: signingActor.id,
        object: ACTIVITY_STREAM_PUBLIC
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox: relay.inboxUrl,
        currentActor: signingActor,
        activity,
        logPrefix: 'followRelay'
      })
      return { followActivityId, ok: isAcceptedStatusCode(statusCode) }
    }
  )

// Unsubscribe from a relay: send Undo(Follow) reusing the Follow id we sent
// (relay.followActivityId), signed by the instance/federation signing actor.
export const unfollowRelay = async (
  relay: Relay,
  signingActor: Actor
): Promise<boolean> =>
  withSpan(
    'activity',
    'unfollowRelay',
    { relayId: relay.id, inbox: relay.inboxUrl },
    async (span) => {
      const followActivityId =
        relay.followActivityId ??
        `https://${signingActor.domain}/${crypto.randomUUID()}`
      const activity: UndoFollow = {
        '@context': ACTIVITY_STREAM_URL,
        id: `${followActivityId}/undo`,
        type: 'Undo',
        actor: signingActor.id,
        object: {
          id: followActivityId,
          type: 'Follow',
          actor: signingActor.id,
          object: ACTIVITY_STREAM_PUBLIC
        }
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox: relay.inboxUrl,
        currentActor: signingActor,
        activity,
        logPrefix: 'unfollowRelay'
      })
      return isAcceptedStatusCode(statusCode)
    }
  )

interface BlockParams {
  uri: string
  currentActor: Actor
  targetActorId: string
  signingActor?: Actor
}

export const block = async ({
  uri,
  currentActor,
  targetActorId,
  signingActor
}: BlockParams) =>
  withSpan(
    'activity',
    'block',
    {
      actorId: currentActor.id,
      targetActorId,
      uri
    },
    async (span) => {
      if (isBlueskyId(targetActorId)) return { ok: false, uri }
      const activity: BlockRequest = {
        '@context': ACTIVITY_STREAM_URL,
        id: uri,
        type: 'Block',
        actor: currentActor.id,
        object: targetActorId
      }

      const person = await getActorPerson({
        actorId: targetActorId,
        signingActor
      })
      const targetInbox = person?.inbox ?? `${targetActorId}/inbox`

      const statusCode = await postActivityToInbox({
        span,
        inbox: targetInbox,
        currentActor,
        activity,
        logPrefix: 'block'
      })
      return { ok: isAcceptedStatusCode(statusCode), uri }
    }
  )

interface FlagParams {
  uri: string
  currentActor: Actor
  targetActorId: string
  objects: string | string[]
  content: string
  signingActor?: Actor
}

export const sendFlag = async ({
  uri,
  currentActor,
  targetActorId,
  objects,
  content,
  signingActor
}: FlagParams) =>
  withSpan(
    'activity',
    'sendFlag',
    {
      actorId: currentActor.id,
      targetActorId,
      uri
    },
    async (span) => {
      if (isBlueskyId(targetActorId)) return { ok: false, uri }
      const activity: FlagRequest = {
        '@context': ACTIVITY_STREAM_URL,
        id: uri,
        type: 'Flag',
        actor: currentActor.id,
        content,
        object: objects
      }

      const person = await getActorPerson({
        actorId: targetActorId,
        signingActor
      })
      const targetInbox = person?.inbox ?? `${targetActorId}/inbox`

      const statusCode = await postActivityToInbox({
        span,
        inbox: targetInbox,
        currentActor,
        activity,
        logPrefix: 'sendFlag'
      })
      return { ok: isAcceptedStatusCode(statusCode), uri }
    }
  )

export const unblock = async (
  currentActor: Actor,
  block: DomainBlock,
  signingActor?: Actor
) =>
  withSpan(
    'activity',
    'unblock',
    {
      actorId: currentActor.id,
      block: block.id
    },
    async (span) => {
      if (isBlueskyId(block.targetActorId)) return false
      const activity: UndoBlock = {
        '@context': ACTIVITY_STREAM_URL,
        id: `${block.uri}/undo`,
        type: 'Undo',
        actor: currentActor.id,
        object: {
          id: block.uri,
          type: 'Block',
          actor: block.actorId,
          object: block.targetActorId
        }
      }

      const person = await getActorPerson({
        actorId: block.targetActorId,
        signingActor
      })
      const targetInbox = person?.inbox ?? `${block.targetActorId}/inbox`

      const statusCode = await postActivityToInbox({
        span,
        inbox: targetInbox,
        currentActor,
        activity,
        logPrefix: 'unblock'
      })
      return isAcceptedStatusCode(statusCode)
    }
  )

export const acceptFollow = async (
  currentActor: Actor,
  followingInbox: string,
  followRequest: FollowRequest
) =>
  withSpan(
    'activity',
    'acceptFollow',
    {
      actorId: currentActor.id,
      followingInbox
    },
    async (span) => {
      const activity: AcceptFollow = {
        '@context': ACTIVITY_STREAM_URL,
        id: `${currentActor.id}#accepts/followers/${crypto.randomUUID()}`,
        type: 'Accept',
        actor: currentActor.id,
        object: {
          id: followRequest.id,
          type: 'Follow',
          actor: followRequest.actor,
          object: followRequest.object
        }
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox: followingInbox,
        currentActor,
        activity,
        logPrefix: 'acceptFollow'
      })
      return isAcceptedStatusCode(statusCode)
    }
  )

export const rejectFollow = async (
  currentActor: Actor,
  followingInbox: string,
  followRequest: FollowRequest
) =>
  withSpan(
    'activity',
    'rejectFollow',
    {
      actorId: currentActor.id,
      followingInbox
    },
    async (span) => {
      const activity: RejectFollow = {
        '@context': ACTIVITY_STREAM_URL,
        id: `${currentActor.id}#rejects/followers/${crypto.randomUUID()}`,
        type: 'Reject',
        actor: currentActor.id,
        object: {
          id: followRequest.id,
          type: 'Follow',
          actor: followRequest.actor,
          object: followRequest.object
        }
      }
      const statusCode = await postActivityToInbox({
        span,
        inbox: followingInbox,
        currentActor,
        activity,
        logPrefix: 'rejectFollow'
      })
      return isAcceptedStatusCode(statusCode)
    }
  )

const statusIdHash = (statusId: string) =>
  crypto.createHash('md5').update(statusId).digest('hex')

// Shared by sendLike and sendUndoLike so an Undo always names the exact Like id.
const likeActivityId = (actorId: string, statusId: string) =>
  `${actorId}#likes/${statusIdHash(statusId)}`

const publishInteractionDelivery = async ({
  span,
  inbox,
  actorId,
  activityId,
  activity,
  logPrefix
}: {
  span: Span
  inbox: string
  actorId: string
  activityId: string
  activity: Record<string, unknown>
  logPrefix: string
}): Promise<void> => {
  try {
    await getQueue().publish({
      // A fresh id per call: the activity id is stable per actor and status
      // (an Undo names it), and the queue dedups job ids for days, so
      // like, unlike, like again would drop the second Like.
      id: getDeliveryJobId(`${activityId}#${crypto.randomUUID()}`, inbox),
      name: DELIVER_ACTIVITY_JOB_NAME,
      data: {
        inbox,
        actorId,
        activity
      }
    })
  } catch (error) {
    const exception = error instanceof Error ? error : new Error(String(error))
    span.recordException(exception)
    logger.error(
      { err: toLoggableError(error), inbox, actorId, logPrefix },
      `[${logPrefix}] Failed to deliver activity`
    )
  }
}

const isBlueskyInteractionTarget = (status: Status): boolean =>
  isBlueskyStatus(status) || isBlueskyId(getOriginalStatus(status).id)

interface LikeParams {
  currentActor: Actor
  status: Status
}
export const sendLike = async ({ currentActor, status }: LikeParams) =>
  withSpan(
    'activity',
    'sendLike',
    { actorId: currentActor.id, statusId: status.id },
    async (span) => {
      if (isBlueskyInteractionTarget(status) || !status.actor?.inboxUrl) return

      const activity: LikeStatus = {
        '@context': ACTIVITY_STREAM_URL,
        id: likeActivityId(currentActor.id, status.id),
        type: 'Like',
        actor: currentActor.id,
        object: status.id
      }
      await publishInteractionDelivery({
        span,
        inbox: status.actor.inboxUrl,
        actorId: currentActor.id,
        activityId: activity.id,
        activity: activity as unknown as Record<string, unknown>,
        logPrefix: 'sendLike'
      })
    }
  )

interface ReactionParams {
  currentActor: Actor
  status: Status
  // The stored reaction name: a unicode emoji, or a local custom-emoji
  // shortcode whose row is passed alongside so the Emoji tag can be rendered.
  reaction: string
  customEmoji: CustomEmojiData | null
}

const buildReactionActivity = ({
  currentActor,
  status,
  reaction,
  customEmoji
}: ReactionParams): ReactionActivity => {
  const content = getReactionContent(reaction, customEmoji)
  const emojiTag = getReactionEmojiTag(customEmoji)
  return {
    '@context': REACTION_CONTEXT,
    id: reactionActivityId(currentActor.id, status.id, reaction, statusIdHash),
    type: 'Like',
    actor: currentActor.id,
    object: status.id,
    // Misskey sets both; `content` is what every other family reads.
    content,
    _misskey_reaction: content,
    ...(emojiTag ? { tag: [emojiTag] } : {})
  }
}

export const sendReaction = async (params: ReactionParams) =>
  withSpan(
    'activity',
    'sendReaction',
    {
      actorId: params.currentActor.id,
      statusId: params.status.id
    },
    async (span) => {
      const { currentActor, status } = params
      if (isBlueskyInteractionTarget(status) || !status.actor?.inboxUrl) return

      const activity = buildReactionActivity(params)
      await publishInteractionDelivery({
        span,
        inbox: status.actor.inboxUrl,
        actorId: currentActor.id,
        activityId: activity.id,
        activity: activity as unknown as Record<string, unknown>,
        logPrefix: 'sendReaction'
      })
    }
  )

export const sendUndoReaction = async (params: ReactionParams) =>
  withSpan(
    'activity',
    'sendUndoReaction',
    {
      actorId: params.currentActor.id,
      statusId: params.status.id
    },
    async (span) => {
      const { currentActor, status } = params
      if (isBlueskyInteractionTarget(status) || !status.actor?.inboxUrl) return

      const reactionActivity = buildReactionActivity(params)
      const activity: UndoReactionActivity = {
        '@context': REACTION_CONTEXT,
        id: `${reactionActivity.id}/undo`,
        type: 'Undo',
        actor: currentActor.id,
        // Embed the reaction verbatim: Misskey undoes the rendered Like, and a
        // receiver needs the content to know which reaction is being retracted.
        object: reactionActivity
      }
      await publishInteractionDelivery({
        span,
        inbox: status.actor.inboxUrl,
        actorId: currentActor.id,
        activityId: activity.id,
        activity: activity as unknown as Record<string, unknown>,
        logPrefix: 'sendUndoReaction'
      })
    }
  )

interface UndoLikeParams {
  currentActor: Actor
  status: Status
}
export const sendUndoLike = async ({ currentActor, status }: UndoLikeParams) =>
  withSpan(
    'activity',
    'sendUndoLike',
    { actorId: currentActor.id, statusId: status.id },
    async (span) => {
      if (isBlueskyInteractionTarget(status) || !status.actor?.inboxUrl) return

      const likeId = likeActivityId(currentActor.id, status.id)
      const activity: UndoLike = {
        '@context': ACTIVITY_STREAM_URL,
        id: `${likeId}/undo`,
        type: 'Undo',
        actor: currentActor.id,
        object: {
          id: likeId,
          type: 'Like',
          actor: currentActor.id,
          object: status.id
        }
      }
      await publishInteractionDelivery({
        span,
        inbox: status.actor.inboxUrl,
        actorId: currentActor.id,
        activityId: activity.id,
        activity: activity as unknown as Record<string, unknown>,
        logPrefix: 'sendUndoLike'
      })
    }
  )

interface SendPollVotesParams {
  currentActor: Actor
  status: StatusPoll
  choices: number[]
}

export const sendPollVotes = async ({
  currentActor,
  status,
  choices
}: SendPollVotesParams) =>
  withSpan(
    'activity',
    'sendPollVotes',
    {
      actorId: currentActor.id,
      statusId: status.id,
      choices: choices.join(',')
    },
    async (span) => {
      if (isBlueskyInteractionTarget(status) || !status.actor?.inboxUrl) return

      for (const choiceIndex of choices) {
        const choice = status.choices[choiceIndex]
        if (!choice) continue

        const voteId = `${currentActor.id}#votes/${crypto.randomUUID()}`

        const voteNote = {
          id: voteId,
          type: 'Note' as const,
          attributedTo: currentActor.id,
          inReplyTo: status.id,
          name: choice.title,
          to: [status.actorId],
          cc: [],
          tag: [],
          published: getISOTimeUTC(Date.now())
        }

        const activity: CreateStatus = {
          '@context': ACTIVITY_STREAM_URL,
          id: `${voteId}/activity`,
          type: CreateAction,
          actor: currentActor.id,
          published: voteNote.published,
          to: voteNote.to,
          cc: [],
          object: voteNote
        }

        await publishInteractionDelivery({
          span,
          inbox: status.actor.inboxUrl,
          actorId: currentActor.id,
          activityId: activity.id,
          activity: activity as unknown as Record<string, unknown>,
          logPrefix: 'sendPollVotes'
        })
      }
    }
  )

interface ForwardActivityParams {
  signingActor: Actor
  inbox: string
  activity: object
}

export const forwardActivity = async ({
  signingActor,
  inbox,
  activity
}: ForwardActivityParams) =>
  withSpan(
    'activity',
    'forwardActivity',
    {
      actorId: signingActor.id,
      inbox
    },
    async (span) => {
      return postActivityToInbox({
        span,
        inbox,
        currentActor: signingActor,
        activity,
        logPrefix: 'forwardActivity',
        silenceTimeout: true
      })
    }
  )
