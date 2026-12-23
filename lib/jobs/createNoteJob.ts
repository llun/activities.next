import { z } from 'zod'

import {
  assertActorCanFederate,
  recordActorIfNeeded
} from '@/lib/actions/utils'
import {
  BaseNote,
  getContent,
  getLanguage,
  getQuoteTargetId,
  getReply,
  getStatusUrl,
  getSummary
} from '@/lib/activities/note'
import { NOTE_ACTIVITY_CONTEXT } from '@/lib/activities/noteContext'
import { isPubliclyAddressed } from '@/lib/database/domains/status/status'
import { createRemoteAttachments } from '@/lib/jobs/noteAttachments'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import {
  getForwardActivityJobMessages,
  getForwardingTargetLocalActorIds,
  groupForwardingTargets,
  resolveForwardingInboxes,
  shouldForwardActivity
} from '@/lib/services/federation/forwardingDelivery'
import { forwardToNoOneWhenFederationPolicyUnavailable } from '@/lib/services/federation/policyUnavailable'
import { persistDetectedLanguage } from '@/lib/services/language-detection'
import { syncStatusLinkPreview } from '@/lib/services/link-previews/syncStatusLinkPreview'
import { notifyPostAlert } from '@/lib/services/notifications/notifyPostAlert'
import { getQueue } from '@/lib/services/queue'
import {
  persistInboundQuoteEdge,
  resolveInboundQuotedStatus
} from '@/lib/services/quotes/persistInboundQuoteEdge'
import { queueMissingParentFetch } from '@/lib/services/statuses/parentBackfill'
import { addStatusToTimelines } from '@/lib/services/timelines'
import {
  ArticleContent,
  AudioContent,
  ENTITY_TYPE_QUESTION,
  EventContent,
  ImageContent,
  Note,
  PageContent,
  VideoContent
} from '@/lib/types/activitypub'
import { CreateAction } from '@/lib/types/activitypub/activities'
import { StatusType } from '@/lib/types/domain/status'
import {
  isSameActivityPubOrigin,
  normalizeActivityPubContent,
  normalizeActorId,
  toRecipientArray
} from '@/lib/utils/activitypub'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { toLoggableUrl } from '@/lib/utils/loggableUrl'
import { logger } from '@/lib/utils/logger'

import { createJobHandle } from './createJobHandle'
import { createPollJob } from './createPollJob'
import { CREATE_NOTE_JOB_NAME, CREATE_POLL_JOB_NAME } from './names'
import { persistNoteTags } from './noteTags'
import { actorMatchesVerifiedSender } from './verifiedSender'

export const createNoteJob = createJobHandle(
  CREATE_NOTE_JOB_NAME,
  async (database, message) => {
    // Intentionally excludes Question: poll creation is routed to
    // createPollJob by getJobMessage, so a Question payload never reaches here.
    // The parsed note-like subset is a subset of BaseNote, so the cast widens.
    const BaseNoteSchema = z.union([
      Note,
      ImageContent,
      PageContent,
      ArticleContent,
      VideoContent,
      AudioContent,
      EventContent
    ])
    const parseResult = BaseNoteSchema.safeParse(
      normalizeActivityPubContent(message.data)
    )
    if (!parseResult.success) {
      logger.warn({
        message: 'Dropping malformed note payload',
        job: CREATE_NOTE_JOB_NAME,
        statusId: (message.data as { id?: unknown } | null)?.id
      })
      return
    }
    const note = parseResult.data as BaseNote
    if (!actorMatchesVerifiedSender(note.attributedTo, message)) {
      return
    }
    if (!isSameActivityPubOrigin(note.id, note.attributedTo)) {
      logger.warn({
        message: 'Dropping note whose id is not on the author origin',
        job: CREATE_NOTE_JOB_NAME,
        statusId: toLoggableUrl(note.id),
        actorId: toLoggableUrl(note.attributedTo)
      })
      return
    }
    if (await isLocalDomain(database, note.id)) {
      logger.warn({
        message: 'Dropping note with local-domain id',
        job: CREATE_NOTE_JOB_NAME,
        statusId: toLoggableUrl(note.id)
      })
      return
    }

    const existingStatus = await database.getStatus({
      statusId: note.id,
      withReplies: false
    })
    if (existingStatus) {
      return
    }

    if (
      note.type !== StatusType.enum.Note &&
      note.type !== 'Image' &&
      note.type !== 'Page' &&
      note.type !== 'Article' &&
      note.type !== 'Video' &&
      note.type !== 'Audio' &&
      note.type !== 'Event'
    ) {
      return
    }

    const text = getContent(note)
    const summary = getSummary(note)
    const language = getLanguage(note)
    const actorId = normalizeActorId(note.attributedTo) ?? note.attributedTo
    // A note's `url` is its identity on the surfaces that resolve a status by
    // url (reply threading, parent backfill, search permalinks), so a peer may
    // only name a url on its own origin. A cross-origin url would let a signed
    // note pre-empt another status; fall back to the note's own id.
    const statusUrl = getStatusUrl(note)

    const publishedAt = new Date(note.published).getTime()

    await assertActorCanFederate({
      actorId,
      database
    })

    // Recorded before the insert, not alongside it: a policy error from
    // recording must fail the job before the row exists, since a retry stops
    // at the existing-row check above.
    await recordActorIfNeeded({
      actorId,
      database,
      signingActor: { domain: message.signingDomain }
    })
    const createResult = await database.createNoteWithResult({
      id: note.id,
      url:
        statusUrl && isSameActivityPubOrigin(statusUrl, note.id)
          ? statusUrl
          : note.id,

      actorId,

      text,
      summary,
      sensitive: note.sensitive === true,
      language,

      to: toRecipientArray(note.to),
      cc: toRecipientArray(note.cc),

      reply: getReply(note.inReplyTo) || '',
      createdAt: publishedAt
    })
    const { status, isNew } = createResult

    // A concurrent delivery of the same note won the unique-key insert, so this
    // call recovered the winner's row rather than creating one. The winner's own
    // run owns every side effect below — the quote edge, tags, hashtag counters,
    // attachments, timelines and link preview — so re-running them here would
    // double-count (an inflated hashtag counter, duplicate tags/timeline rows).
    // This is the concurrent-race twin of the `if (existingStatus) return` guard
    // above, which drops a sequential duplicate the same way.
    if (!isNew) {
      return
    }

    // Content-detected language, stored separately from the declared
    // `language` above so the Translate gate can fall back to it when a
    // remote note's declared/default language doesn't match its actual
    // content (e.g. mislabeled or untagged posts).
    await persistDetectedLanguage({
      database,
      statusId: status.id,
      text,
      html: true,
      declaredLanguage: language
    })

    // Record the quote edge (FEP-044f) if this note quotes another status. The
    // state is derived from the receiver rules; a fetch/verification failure
    // degrades to `pending` and never drops the note.
    const quotedStatusId = getQuoteTargetId(note)
    if (quotedStatusId) {
      // A Mastodon 4.5 quote references a post we usually do not already store,
      // so the shared resolver fetches it (instance-signed, mirroring the boost
      // path in createAnnounceJob) when the note carries a stamp worth
      // verifying. `skipQuoteResolution` bounds that to a single hop so a chain
      // of quoting notes cannot drive unbounded recursive fetches.
      const quotedStatus = message.skipQuoteResolution
        ? await database.getStatus({
            statusId: quotedStatusId,
            withReplies: false
          })
        : await resolveInboundQuotedStatus({
            database,
            note,
            quotedStatusId,
            signingDomain: message.signingDomain,
            storeNote: (fetchedQuotedNote, bound) => {
              if (fetchedQuotedNote.type === ENTITY_TYPE_QUESTION) {
                return createPollJob(database, {
                  id: fetchedQuotedNote.id,
                  name: CREATE_POLL_JOB_NAME,
                  data: fetchedQuotedNote,
                  ...bound
                })
              }
              return createNoteJob(database, {
                id: fetchedQuotedNote.id,
                name: CREATE_NOTE_JOB_NAME,
                data: fetchedQuotedNote,
                ...bound
              })
            }
          })
      // Derive and write the edge. An edge may already exist here (e.g. we
      // accepted this actor's QuoteRequest before the Create Note arrived); the
      // shared helper advances it through the one-way state machine so a
      // re-derived `pending` never downgrades an accepted edge.
      await persistInboundQuoteEdge({
        database,
        note,
        actorId,
        quotedStatus,
        quotedStatusId,
        signingDomain: message.signingDomain
      })
    }

    // Tags must be persisted before timeline rules run so that
    // notifyRemoteReplyAndMention can verify mentions via tags rather than text
    // content.
    const affectedHashtags = await persistNoteTags({
      database,
      statusId: note.id,
      note
    })
    // The count is served to anonymous /tags/<tag> visitors; a followers-only
    // or direct note must not move it.
    if (
      isPubliclyAddressed({
        to: toRecipientArray(note.to),
        cc: toRecipientArray(note.cc)
      })
    ) {
      for (const hashtag of affectedHashtags) {
        await database.increaseHashtagCounter({ hashtag: hashtag.slice(1) })
      }
    }
    if (affectedHashtags.length > 0) {
      await database.indexHashtagSearchDocuments({
        hashtags: affectedHashtags
      })
    }

    await Promise.all([
      addStatusToTimelines(database, status),
      createRemoteAttachments({ database, statusId: note.id, note })
    ])

    // Post alerts for the local accounts that turned them on for the author.
    // A post fetched long after it was published (an outbox backfill, a
    // thread resolved on read) is outside the real-time window and alerts no
    // one. Never throws.
    await notifyPostAlert({ database, status })

    // A remote status gets a card too — most of a timeline is remote, so
    // without this the feature barely exists. The fetch is delayed by a random
    // interval under a real queue so this instance is not part of a thundering
    // herd on a widely-shared link.
    //
    // Scheduled last, after the status is on timelines, for the same reason the
    // local create and edit paths schedule after their publish: on the default
    // in-process queue this runs the third-party fetch inline, and an inbound
    // post should not wait on someone else's server to become visible here.
    await syncStatusLinkPreview({ database, status })

    try {
      // Outbound Inbox Forwarding (W3C ActivityPub §7.1.2):
      // Fan out verified public replies and mentions of local users to their followers.
      if (
        shouldForwardActivity({
          message,
          authorActorId: actorId,
          activityId: note.id,
          to: note.to,
          cc: note.cc
        })
      ) {
        const targetLocalActorIds = await getForwardingTargetLocalActorIds({
          database,
          inReplyTo: note.inReplyTo,
          tags: note.tag,
          to: note.to,
          cc: note.cc
        })

        for (const group of await groupForwardingTargets(
          database,
          targetLocalActorIds
        )) {
          const inboxes = await resolveForwardingInboxes({
            database,
            targetLocalActorIds: group.targetLocalActorIds,
            authorActorId: actorId,
            to: note.to,
            cc: note.cc
          }).catch(forwardToNoOneWhenFederationPolicyUnavailable)

          if (inboxes.length > 0) {
            const createActivity = {
              '@context': NOTE_ACTIVITY_CONTEXT,
              id: `${note.id}#activity`,
              type: CreateAction,
              actor: note.attributedTo,
              published: note.published,
              to: note.to,
              cc: note.cc,
              object: note
            }

            for (const forwardMessage of getForwardActivityJobMessages({
              id: `${getHashFromString(note.id)}#forward${group.idSuffix}`,
              activity: createActivity,
              inboxes,
              localActorId: group.targetLocalActorIds[0],
              signingDomain: group.signingDomain
            })) {
              await getQueue().publish(forwardMessage)
            }
          }
        }
      }
    } finally {
      // A reply whose parent is not stored here queues the parent's fetch
      // (Mastodon's ThreadResolveWorker), which walks on up the chain. The
      // helper skips a stored, local or blocked parent and queues a parent
      // once per cooldown, so a burst of replies to one missing post fetches
      // it once. Last, and not awaited under the in-process queue, so the
      // fetch never holds up forwarding or the sender's delivery; in
      // `finally`, so a failed forward still queues it (and still throws, as
      // the helper itself never does).
      await queueMissingParentFetch({
        database,
        inReplyTo: getReply(note.inReplyTo),
        signingDomain: message.signingDomain,
        detachInline: true
      })
    }
  }
)
