import { z } from 'zod'

import {
  BaseNote,
  getContent,
  getLanguage,
  getSummary
} from '@/lib/activities/note'
import { NOTE_ACTIVITY_CONTEXT } from '@/lib/activities/noteContext'
import { normalizeHashtagSearchName } from '@/lib/database/domains/search/rows'
import { isPubliclyAddressed } from '@/lib/database/domains/status/status'
import { Database } from '@/lib/database/types'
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
import { notifyQuotedStatusUpdate } from '@/lib/services/notifications/notifyQuotedStatusUpdate'
import { notifyStatusUpdate } from '@/lib/services/notifications/notifyStatusUpdate'
import { getQueue } from '@/lib/services/queue'
import { syncQuoteEdgeFromUpdate } from '@/lib/services/quotes/persistInboundQuoteEdge'
import { syncHashtagCounters } from '@/lib/services/statuses/hashtagCounters'
import { notifyRemoteMention } from '@/lib/services/timelines/mentionNotification'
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
import { UpdateAction } from '@/lib/types/activitypub/activities'
import { Actor, getActorURL } from '@/lib/types/domain/actor'
import { isFitnessAttachment } from '@/lib/types/domain/attachment'
import { Status, StatusType } from '@/lib/types/domain/status'
import {
  normalizeActivityPubContent,
  normalizeActorId
} from '@/lib/utils/activitypub'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { createJobHandle } from './createJobHandle'
import { createNoteJob } from './createNoteJob'
import { createPollJob } from './createPollJob'
import {
  CREATE_NOTE_JOB_NAME,
  CREATE_POLL_JOB_NAME,
  UPDATE_NOTE_JOB_NAME
} from './names'
import {
  buildRemoteAttachments,
  getRemoteAttachmentDocuments
} from './noteAttachments'
import { planNoteTags, storePlannedTags } from './noteTags'

/**
 * Replaces the stored attachments of a remote note when the Update carries a
 * different list (an edited photo, one added or removed), compared by URL and
 * order. Mastodon replaces media on Update the same way. Only the rows the
 * note brought along are replaced: an attachment of a local media row and a
 * fitness file are never touched, and a local status is left alone.
 */
const syncRemoteAttachments = async ({
  database,
  note,
  status
}: {
  database: Database
  note: BaseNote
  status: Status
}) => {
  if (status.isLocalActor || status.type !== StatusType.enum.Note) return

  const incoming = getRemoteAttachmentDocuments(note, {
    withoutFitness: true
  }).map((attachment) => attachment.url)
  const stored = status.attachments
    .filter(
      (attachment) =>
        attachment.mediaId == null && !isFitnessAttachment(attachment)
    )
    .map((attachment) => attachment.url)
  if (
    incoming.length === stored.length &&
    incoming.every((url, index) => url === stored[index])
  ) {
    return
  }

  // Built first (a video's playback type may need a fetch), then swapped in
  // one transaction: a failure leaves the stored rows as they were, and no
  // reader sees the post without its media in between.
  const attachments = await buildRemoteAttachments({
    statusId: status.id,
    note,
    withoutFitness: true
  })
  await database.replaceRemoteAttachmentsForStatus({
    statusId: status.id,
    attachments
  })
}

/**
 * Replaces the stored emoji, hashtag and mention tags of a remote note with the
 * ones the Update carries, as Mastodon does (an Update's `tag` is the new full
 * set). Hashtag counters only move for hashtags that were added or removed, and
 * only for publicly addressed notes, matching Create and Delete. Local statuses are left
 * alone.
 */
const syncRemoteTags = async ({
  database,
  note,
  status
}: {
  database: Database
  note: BaseNote
  status: Status
}): Promise<{
  previousMentionValues: Set<string>
  hasNewMentionCandidates: boolean
}> => {
  if (status.isLocalActor || status.type !== StatusType.enum.Note) {
    return {
      previousMentionValues: new Set(),
      hasNewMentionCandidates: false
    }
  }

  const previousMentionValues = new Set(
    status.tags.filter((tag) => tag.type === 'mention').map((tag) => tag.value)
  )

  // Built from the raw stored names, without re-validating them, as
  // deleteStatus does: a legacy name the current rule rejects must still be
  // decremented and reindexed. A multiset, because a delete decrements once
  // per stored row, so rows that differ only in case count separately.
  const previousCounts = new Map<string, number>()
  for (const tag of status.tags) {
    if (tag.type !== 'hashtag') continue
    const name = normalizeHashtagSearchName(tag.name)
    if (name) previousCounts.set(name, (previousCounts.get(name) ?? 0) + 1)
  }

  // The new set is planned and validated before any stored row is removed, so
  // an invalid tag in the Update never leaves the note without its tags.
  const planned = planNoteTags(note)
  await Promise.all(
    (['emoji', 'hashtag', 'mention'] as const).map((type) =>
      database.deleteStatusTagsByType({ statusId: status.id, type })
    )
  )
  const current = await storePlannedTags({
    database,
    statusId: status.id,
    tags: planned
  })

  // Both sides are bare lowercase names, the way the counters are keyed. The
  // stored rows are now `current` (one per name), so each counter moves by the
  // difference to what the old rows had counted. The rule is the one Create and
  // Delete use, so a legacy bare-`Public` row moves nothing.
  const currentNames = [...new Set(current.map(normalizeHashtagSearchName))]
  await syncHashtagCounters({
    database,
    previousCounts,
    currentNames,
    publiclyAddressed: isPubliclyAddressed({ to: status.to, cc: status.cc })
  })

  return {
    previousMentionValues,
    hasNewMentionCandidates: planned.some(
      (tag) => tag.type === 'mention' && !previousMentionValues.has(tag.value)
    )
  }
}

const resolveLocalActorFromMentionHref = async (
  database: Database,
  href: string
): Promise<Actor | null> => {
  const byId = await database.getActorFromId({ id: href })
  if (byId) return byId.privateKey ? byId : null

  try {
    const url = new URL(href)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const match = /^\/@([^/]+)$/.exec(url.pathname)
    if (!match) return null
    const byUsername = await database.getActorFromUsername({
      username: decodeURIComponent(match[1]),
      domain: url.host
    })
    return byUsername?.privateKey ? byUsername : null
  } catch {
    return null
  }
}

const notifyNewRemoteMentions = async ({
  database,
  statusId,
  previousMentionValues
}: {
  database: Database
  statusId: string
  previousMentionValues: ReadonlySet<string>
}): Promise<Status | null> => {
  try {
    const updatedStatus = await database.getStatus({
      statusId,
      withReplies: false
    })
    if (
      !updatedStatus ||
      updatedStatus.isLocalActor ||
      updatedStatus.type !== StatusType.enum.Note
    ) {
      return updatedStatus
    }

    const newMentionHrefs = [
      ...new Set(
        updatedStatus.tags
          .filter(
            (tag) =>
              tag.type === 'mention' && !previousMentionValues.has(tag.value)
          )
          .map((tag) => tag.value)
      )
    ]
    if (newMentionHrefs.length === 0) return updatedStatus

    const seenActorIds = new Set<string>()
    for (const href of newMentionHrefs) {
      const localActor = await resolveLocalActorFromMentionHref(database, href)
      if (!localActor || seenActorIds.has(localActor.id)) continue
      seenActorIds.add(localActor.id)
      if (
        previousMentionValues.has(localActor.id) ||
        previousMentionValues.has(getActorURL(localActor))
      ) {
        continue
      }

      try {
        await notifyRemoteMention({
          database,
          currentActor: localActor,
          status: updatedStatus
        })
      } catch (error) {
        logger.error({
          message:
            'Failed to create remote edit mention notification; continuing',
          statusId,
          actorId: localActor.id,
          err: toLoggableError(error)
        })
      }
    }

    return updatedStatus
  } catch (error) {
    logger.error({
      message: 'Failed to process remote edit mentions; continuing',
      statusId,
      err: toLoggableError(error)
    })
    return null
  }
}

export const updateNoteJob = createJobHandle(
  UPDATE_NOTE_JOB_NAME,
  async (database, message) => {
    // Intentionally excludes Question: poll updates are routed to updatePollJob
    // by getJobMessage, so a Question payload never reaches here. The parsed
    // note-like subset is a subset of BaseNote, so the cast widens.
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
        message: 'Dropping malformed note update payload',
        job: UPDATE_NOTE_JOB_NAME,
        statusId: (message.data as { id?: unknown } | null)?.id
      })
      return
    }
    const note = parseResult.data as BaseNote
    const existingStatus = await database.getStatus({
      statusId: note.id,
      withReplies: false
    })
    if (!existingStatus || existingStatus.type !== StatusType.enum.Note) {
      return
    }

    // An Update may only be applied by the note's OWN author. Routing verifies
    // the payload's `attributedTo` against the signer (`getJobMessage`'s
    // `bindObjectToSender`), which an attacker satisfies by attributing
    // the payload to themselves while pointing `id` at someone else's status —
    // so without this the target is resolved by `note.id` alone and any
    // federated actor can rewrite the text of any stored status, local users
    // included, complete with a `status_history` revision that makes the
    // defacement read as a genuine edit by the victim.
    if (
      normalizeActorId(note.attributedTo) !==
      normalizeActorId(existingStatus.actorId)
    ) {
      logger.warn({
        message: 'Ignoring an Update for a status the sender does not own',
        statusId: note.id,
        statusActorId: existingStatus.actorId,
        updateActorId: note.attributedTo
      })
      return
    }

    // Our own Update, delivered back to us because a local account follows the
    // author. The action that made the edit applied it already, so applying it
    // again adds a second revision, and a late one would undo a newer edit.
    if (existingStatus.isLocalActor) return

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
    // Refresh the language from the edited note, but preserve the existing
    // value when the update carries no locale (updateNote treats `undefined`
    // as "keep").
    const language = getLanguage(note) ?? undefined

    // Only a change to the readable content (text/summary) notifies quoters. A
    // metadata-only Update — interaction/quote policy, visibility, or a
    // re-federated quote-approval stamp — carries unchanged content, and
    // updateNote records a history revision unconditionally, so compare before
    // updating to avoid false "edited a post you quoted" notifications.
    const contentChanged =
      text !== existingStatus.text ||
      (summary || '') !== (existingStatus.summary || '')

    await database.updateNote({
      statusId: note.id,
      summary,
      text,
      // An edit that carries no flag keeps the stored one; an explicit `false`
      // is the author un-marking their media.
      sensitive:
        typeof note.sensitive === 'boolean' ? note.sensitive : undefined,
      language
    })

    await syncRemoteAttachments({ database, note, status: existingStatus })
    const { previousMentionValues, hasNewMentionCandidates } =
      await syncRemoteTags({ database, note, status: existingStatus })

    // A quoter re-federates its note as an Update once the quoted author's
    // Accept hands it a `quoteAuthorization` stamp, so an Update is the second
    // place an approval can arrive. Without re-deriving the edge here a quote
    // approved after its Create stays a "pending approval" tombstone forever,
    // even though every other server shows it as accepted. Runs regardless of
    // `contentChanged` — a stamp-only re-federation carries unchanged content,
    // which is exactly the case this exists for.
    // The quoting actor is this note's STORED author, never the `attributedTo`
    // the Update payload carries: verifyRemoteQuote's self-quote shortcut
    // accepts outright when quoter == quoted author, so trusting a payload
    // field there would let an edit claim authorship it does not have.
    await syncQuoteEdgeFromUpdate({
      database,
      note,
      actorId: existingStatus.actorId,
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

    // Re-detect the content language alongside the edit; the previous
    // detection (if any) is stale once the text changes — persistDetectedLanguage
    // clears the old row when the new content no longer detects confidently.
    await persistDetectedLanguage({
      database,
      statusId: note.id,
      text,
      html: true,
      declaredLanguage: language
    })

    const statusAfterMentions = hasNewMentionCandidates
      ? await notifyNewRemoteMentions({
          database,
          statusId: note.id,
          previousMentionValues
        })
      : null

    // Re-run the preview card only for a real content edit, for the same reason
    // the quoter notification below is gated on it: a metadata-only Update
    // carries the same text and cannot have moved the link.
    if (contentChanged) {
      const updatedStatus =
        statusAfterMentions ?? (await database.getStatus({ statusId: note.id }))
      if (updatedStatus) {
        await syncStatusLinkPreview({ database, status: updatedStatus })
      }
    }

    // A remote status our users may have quoted was edited elsewhere; notify the
    // local authors of accepted quotes of it, but only for a real content edit
    // (a metadata-only Update must not spam quoters). The edit's author is the
    // source.
    if (contentChanged) {
      await notifyQuotedStatusUpdate({
        database,
        quotedStatusId: note.id,
        sourceActorId: existingStatus.actorId
      })
      // And the local accounts that reposted it (Mastodon's `update`).
      await notifyStatusUpdate({ database, statusId: note.id })
    }

    // Outbound Inbox Forwarding (W3C ActivityPub §7.1.2):
    // Fan out verified public replies and mentions of local users to their followers.
    if (
      shouldForwardActivity({
        message,
        authorActorId: note.attributedTo,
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
          authorActorId: note.attributedTo,
          to: note.to,
          cc: note.cc
        }).catch(forwardToNoOneWhenFederationPolicyUnavailable)

        if (inboxes.length > 0) {
          // Each edit must forward under its own ids: the queue (and QStash)
          // dedupe by job id and receivers dedupe by activity id, so a fixed id
          // drops every edit after the first. Forwarding only runs for a direct
          // inbox delivery, whose job id is getInboxJobId(activity.id): unique
          // per Update activity and the same on a retry of it.
          const revision = getHashFromString(message.id)

          const updateActivity = {
            '@context': NOTE_ACTIVITY_CONTEXT,
            id: `${note.id}#updates/${revision}`,
            type: UpdateAction,
            actor: note.attributedTo,
            published: note.published,
            to: note.to,
            cc: note.cc,
            object: note
          }

          for (const forwardMessage of getForwardActivityJobMessages({
            id: getHashFromString(
              `${note.id}#forward-update/${revision}${group.idSuffix}`
            ),
            activity: updateActivity,
            inboxes,
            localActorId: group.targetLocalActorIds[0],
            signingDomain: group.signingDomain
          })) {
            await getQueue().publish(forwardMessage)
          }
        }
      }
    }
  }
)
