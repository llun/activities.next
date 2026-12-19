import {
  IDEMPOTENCY_PENDING_STALE_MS,
  IdempotencyConflictError,
  IdempotencyDeletedError,
  IdempotencyInProgressError,
  StatusPublishFailedError
} from '@/lib/database/domains/idempotency/types'
import { Database } from '@/lib/database/types'
import {
  PROCESS_FITNESS_FILE_JOB_NAME,
  SEND_NOTE_JOB_NAME,
  SEND_QUOTE_REQUEST_JOB_NAME
} from '@/lib/jobs/names'
import {
  enqueueBlueskyCrosspost,
  enqueueBlueskyCrosspostForStatus
} from '@/lib/services/bluesky/crosspost'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildMentionEmail } from '@/lib/services/email/templates/mention'
import { buildReplyEmail } from '@/lib/services/email/templates/reply'
import { getCommunityForNewReply } from '@/lib/services/federation/replyCommunity'
import { appendSubjectHashtags } from '@/lib/services/gallery/subjectHashtags'
import { persistDetectedLanguage } from '@/lib/services/language-detection'
import { syncStatusLinkPreview } from '@/lib/services/link-previews/syncStatusLinkPreview'
import {
  EMPTY_ATTACHMENT_MEDIA_METADATA,
  resolveOwnedAttachments
} from '@/lib/services/medias/attachmentMediaMetadata'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { queuePostAlert } from '@/lib/services/notifications/queuePostAlert'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { queuePollCloseUpdate } from '@/lib/services/polls/queuePollCloseUpdate'
import { getQueue } from '@/lib/services/queue'
import type { JobMessage } from '@/lib/services/queue/type'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import {
  canActorReadStatus,
  isPublicOrUnlisted
} from '@/lib/services/statusAccess'
import { addStatusToTimelines } from '@/lib/services/timelines'
import { hasMentionNotification } from '@/lib/services/timelines/mentionNotification'
import { Mention } from '@/lib/types/activitypub'
import { NotificationType } from '@/lib/types/database/operations'
import {
  Actor,
  getMention,
  getMentionFromActorID
} from '@/lib/types/domain/actor'
import { PostBoxAttachment } from '@/lib/types/domain/attachment'
import {
  QuoteApprovalPolicy,
  Status,
  StatusNote,
  StatusType,
  getOriginalStatus,
  isBlueskyStatus
} from '@/lib/types/domain/status'
import { getLocalStatusId } from '@/lib/utils/activitypubId'
import {
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_PUBLIC_COMPACT
} from '@/lib/utils/activitystream'
import { isBlueskyId, isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import {
  MastodonVisibility,
  getStatusVisibility,
  getTrustedFollowersUrl,
  isFollowersCollection
} from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'
import {
  getPostingLanguage,
  parseLanguageCode
} from '@/lib/utils/postingLanguage'
import { generatePublicId } from '@/lib/utils/publicId'
import { MENTION_GLOBAL_REGEX } from '@/lib/utils/text/convertMarkdownText'
import { getEmojiTags } from '@/lib/utils/text/getEmojiTags'
import { getHashtags } from '@/lib/utils/text/getHashtags'
import { getMentions } from '@/lib/utils/text/getMentions'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { withSpan } from '@/lib/utils/trace'

const inFlightStatusCreations = new Map<string, Promise<void>>()

export const waitForInFlightStatusCreation = async (
  statusId: string
): Promise<void> => {
  const inflight = inFlightStatusCreations.get(statusId)
  if (inflight) {
    await inflight
  }
}

export const trackInFlightStatusCreation = (statusId: string): (() => void) => {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  inFlightStatusCreations.set(statusId, promise)
  return () => {
    resolve()
    inFlightStatusCreations.delete(statusId)
  }
}

// Awaits every write before failing with the first error, so a discard that
// follows never races a sibling insert that is still running.
export const settleAll = async (work: Promise<unknown>[]): Promise<void> => {
  const results = await Promise.allSettled(work)
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  if (failure) throw failure.reason
}

// One best-effort step of a status write: a failure is logged and the write
// still succeeds.
export const runBestEffortStep = async (
  statusId: string,
  step: string,
  work: () => Promise<unknown>,
  action = 'Status create'
): Promise<void> => {
  try {
    await work()
  } catch (error) {
    logger.error({
      message: `${action}: ${step} failed`,
      statusId,
      err: toLoggableError(error)
    })
  }
}

// The federation job of a created status: PROCESS_FITNESS_FILE (which sends
// the note itself) for a fitness post, SEND_NOTE otherwise (including polls).
// The id is derived from the status, so queueing it again is deduplicated.
// A fitness post is cross-posted to Bluesky once it is processed, so the
// author's choice for it rides along with the processing job.
const getStatusCreationJob = (
  actorId: string,
  status: Status,
  fitnessFileId?: string,
  blueskyCrosspost?: boolean
): JobMessage => {
  const id = getHashFromString(status.id)
  return fitnessFileId
    ? {
        id,
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId,
          statusId: status.id,
          fitnessFileId,
          ...(blueskyCrosspost !== undefined ? { blueskyCrosspost } : {})
        }
      }
    : {
        id,
        name: SEND_NOTE_JOB_NAME,
        data: { actorId, statusId: status.id }
      }
}

// Queues the federation job of a status whose key the caller has just taken
// to 'publishing' (claimIdempotencyKeyPublish), or that has no key. Once the
// queue accepts the job the key moves to 'complete'. A queue error is
// ambiguous (the job may have been accepted, or run inline), so the post is
// kept: its key moves to 'publish_failed', so a retry with the key queues the
// job again, and the request fails with StatusPublishFailedError. When either
// state write fails the key stays 'publishing', and a retry queues the job
// again (with the same id) once that is IDEMPOTENCY_PENDING_STALE_MS old.
const queueStatusCreationJob = async ({
  database,
  actor,
  actorId,
  status,
  fitnessFileId,
  blueskyCrosspost,
  key
}: {
  database: Database
  actor?: Actor
  actorId: string
  status: Status
  fitnessFileId?: string
  blueskyCrosspost?: boolean
  key?: string
}): Promise<void> => {
  // Never enqueue an ActivityPub delivery job for a Bluesky status.
  if (isBlueskyStatus(status) || isBlueskyId(status.id)) return
  const job = getStatusCreationJob(
    actorId,
    status,
    fitnessFileId,
    blueskyCrosspost
  )
  try {
    await getQueue().publish(job)
  } catch (error) {
    logger.error({
      message: 'Status create: federation job could not be queued',
      statusId: status.id,
      err: toLoggableError(error)
    })
    if (key) {
      await runBestEffortStep(status.id, 'Idempotency-Key publish_failed', () =>
        database.setIdempotencyKeyState({
          actorId,
          key,
          statusId: status.id,
          state: 'publish_failed'
        })
      )
    }
    throw new StatusPublishFailedError(Boolean(key))
  }
  if (status.type === StatusType.enum.Poll) {
    await queuePollCloseUpdate(status)
  }
  // A fitness post goes once processed (processFitnessFileJob), with its map
  // and summary (carrying `blueskyCrosspost` above). Run before marking the
  // key complete so a crash before the cross-post is claimed recovers on retry;
  // claimBlueskyCrosspost is idempotent so an existing row in any state is left
  // alone.
  if (!fitnessFileId) {
    await runBestEffortStep(status.id, 'Bluesky cross-post', () =>
      actor
        ? enqueueBlueskyCrosspost(database, {
            actor,
            status,
            wanted: blueskyCrosspost
          })
        : enqueueBlueskyCrosspostForStatus(database, {
            actorId,
            statusId: status.id,
            wanted: blueskyCrosspost
          })
    )
  }
  if (key) {
    await runBestEffortStep(status.id, 'Idempotency-Key complete', () =>
      database.setIdempotencyKeyState({
        actorId,
        key,
        statusId: status.id,
        state: 'complete'
      })
    )
  }
}

// The commit point of a status create, after which the post is never
// discarded. With a key, the job is queued only if this request takes the
// key from 'pending' to 'publishing' first: a retry that took over a stale
// 'pending' key has queued it already, and a discard keeps a post whose key
// has moved on. A failed claim leaves the key 'pending' (a retry gets 409
// until it is IDEMPOTENCY_PENDING_STALE_MS old, then queues the job) and fails
// the request with StatusPublishFailedError.
export const publishCreatedStatus = async ({
  database,
  actor,
  actorId,
  status,
  fitnessFileId,
  blueskyCrosspost,
  idempotency
}: {
  database: Database
  actor?: Actor
  actorId: string
  status: Status
  fitnessFileId?: string
  blueskyCrosspost?: boolean
  idempotency?: { key: string }
}): Promise<void> => {
  if (idempotency) {
    let claimed: boolean
    try {
      claimed = await database.claimIdempotencyKeyPublish({
        actorId,
        key: idempotency.key,
        statusId: status.id
      })
    } catch (error) {
      logger.error({
        message: 'Status create: Idempotency-Key could not be claimed',
        statusId: status.id,
        err: toLoggableError(error)
      })
      throw new StatusPublishFailedError(true)
    }
    if (!claimed) return
  }
  await queueStatusCreationJob({
    database,
    actor,
    actorId,
    status,
    fitnessFileId,
    blueskyCrosspost,
    key: idempotency?.key
  })
}

// Answers a retry with the key that claimed `statusId`, after waiting out an
// in-process create of it, by the key's state:
// - 'complete': the status;
// - 'publish_failed', or 'pending' or 'publishing' for longer than
//   IDEMPOTENCY_PENDING_STALE_MS (its process most likely stopped): takes the
//   key and queues the job again, then the status (StatusPublishFailedError
//   when the queue refuses again); when another request took the key first,
//   answers by its new state;
// - a fresher 'pending' or 'publishing': IdempotencyInProgressError, as
//   another process may still be creating or queueing it.
// Null when that create failed and discarded its status and key, so a retry
// may create the post afresh; IdempotencyDeletedError when the key outlived
// its status. The key names a post an earlier request saved, so any other
// failure is StatusPublishFailedError, never the route's 400, which would let
// the client post it again under a new key.
export const loadIdempotentStatus = async (
  params: LoadIdempotentStatusParams
): Promise<Status | null> => {
  try {
    return await answerIdempotentStatus(params)
  } catch (error) {
    if (
      error instanceof IdempotencyDeletedError ||
      error instanceof IdempotencyInProgressError ||
      error instanceof StatusPublishFailedError
    ) {
      throw error
    }
    logger.error({
      message: 'Status create: an Idempotency-Key replay failed',
      statusId: params.statusId,
      err: toLoggableError(error)
    })
    throw new StatusPublishFailedError(true)
  }
}

type LoadIdempotentStatusParams = {
  database: Database
  actorId: string
  key: string
  statusId: string
  blueskyCrosspost?: boolean
}

const answerIdempotentStatus = async ({
  database,
  actorId,
  key,
  statusId,
  blueskyCrosspost
}: LoadIdempotentStatusParams): Promise<Status | null> => {
  await waitForInFlightStatusCreation(statusId)
  // The key first: a discard removes the status and the key together, so a
  // key read before the status cannot vouch for a status discarded since.
  const claim = await database.getIdempotencyKey({ actorId, key })
  const status = await database.getStatus({
    statusId,
    currentActorId: actorId,
    withReplies: false
  })
  if (!status) {
    if (claim?.statusId !== statusId) return null
    // A discard may have committed between the two reads: only a key that
    // still names the status means the status was deleted.
    const current = await database.getIdempotencyKey({ actorId, key })
    if (current?.statusId === statusId) {
      throw new IdempotencyDeletedError(statusId)
    }
    return null
  }
  if (
    claim?.statusId !== statusId ||
    claim.state === 'complete' ||
    isBlueskyStatus(status) ||
    isBlueskyId(statusId)
  ) {
    return status
  }
  const taken = await database.claimIdempotencyKeyPublish({
    actorId,
    key,
    statusId,
    staleBefore: new Date(Date.now() - IDEMPOTENCY_PENDING_STALE_MS)
  })
  if (taken) {
    const fitnessFileId =
      status.type === StatusType.enum.Note ? status.fitness?.id : undefined
    await queueStatusCreationJob({
      database,
      actorId,
      status,
      fitnessFileId,
      blueskyCrosspost,
      key
    })
    if (!fitnessFileId) {
      const refreshed = await database
        .getStatus({
          statusId,
          currentActorId: actorId,
          withReplies: false
        })
        .catch(() => null)
      if (refreshed) return refreshed
    }
    return status
  }
  // Another request moved the key since it was read.
  const current = await database.getIdempotencyKey({ actorId, key })
  if (current?.statusId !== statusId) return null
  if (current.state === 'complete') return status
  if (current.state === 'pending' || current.state === 'publishing') {
    throw new IdempotencyInProgressError()
  }
  throw new StatusPublishFailedError(true)
}

export const resolveExistingIdempotentStatus = async ({
  database,
  actorId,
  idempotency,
  blueskyCrosspost
}: {
  database: Database
  actorId: string
  idempotency: { key: string; contentHash: string }
  blueskyCrosspost?: boolean
}): Promise<Status | null> => {
  const existingKey = await database.getIdempotencyKey({
    actorId,
    key: idempotency.key
  })
  if (!existingKey) return null
  if (
    existingKey.contentHash !== null &&
    existingKey.contentHash !== idempotency.contentHash
  ) {
    throw new IdempotencyConflictError()
  }
  return loadIdempotentStatus({
    database,
    actorId,
    key: idempotency.key,
    statusId: existingKey.statusId,
    blueskyCrosspost
  })
}

// Undoes a create whose completion steps failed with `error` before its job
// was queued, and returns the error the request fails with. A discarded post
// fails with `error`, and a retry (with the same Idempotency-Key, if any)
// creates it afresh. A post that stays fails with StatusPublishFailedError, so
// the client keeps its key instead of posting it again: one whose key a retry
// has taken over (and sent) is kept as it was left, and when the discard
// itself fails the status and its 'pending' key remain (a retry gets 409 until
// the key is IDEMPOTENCY_PENDING_STALE_MS old, then sends the post as it was
// left).
export const discardFailedStatusCreate = async ({
  database,
  actorId,
  statusId,
  idempotency,
  error
}: {
  database: Database
  actorId: string
  statusId: string
  idempotency?: { key: string }
  error: unknown
}): Promise<unknown> => {
  try {
    const discarded = await database.discardUnpublishedStatus({
      actorId,
      statusId,
      idempotencyKey: idempotency?.key
    })
    if (discarded) return error
    logger.warn({
      message:
        'Kept a status whose create failed: a retry with its Idempotency-Key already sent it',
      statusId,
      err: toLoggableError(error)
    })
  } catch (discardError) {
    logger.error({
      message: 'Failed to discard a status whose create failed',
      statusId,
      err: toLoggableError(discardError),
      cause: toLoggableError(error)
    })
  }
  return new StatusPublishFailedError(Boolean(idempotency))
}

const getNotificationEligibleActorIds = async (
  database: Database,
  recipientActorIds: string[],
  sourceActorId: string
) => {
  const candidateActorIds = [
    ...new Set(recipientActorIds.filter((actorId) => actorId !== sourceActorId))
  ]
  if (candidateActorIds.length === 0) return new Set<string>()

  const blockRelations = await database.getBlockRelations({
    actorIds: candidateActorIds,
    targetActorIds: [sourceActorId]
  })
  const blockedActorIds = new Set<string>()
  for (const relation of blockRelations) {
    if (relation.actorId === sourceActorId) {
      blockedActorIds.add(relation.targetActorId)
    } else if (relation.targetActorId === sourceActorId) {
      blockedActorIds.add(relation.actorId)
    }
  }

  const muteRelations = await database.getMuteRelations({
    actorIds: candidateActorIds,
    targetActorIds: [sourceActorId]
  })
  const mutedSourceActorIds = new Set(
    muteRelations
      .filter((relation) => relation.notifications)
      .map((relation) => relation.actorId)
  )

  return new Set(
    candidateActorIds.filter(
      (actorId) =>
        !blockedActorIds.has(actorId) && !mutedSourceActorIds.has(actorId)
    )
  )
}

export const getExplicitMentions = (
  text: string,
  mentions: Mention[]
): Mention[] => {
  const explicitMentionNames = new Set(
    Array.from(text.matchAll(MENTION_GLOBAL_REGEX)).map((match) =>
      match[0].trim()
    )
  )

  return mentions.filter((mention) =>
    explicitMentionNames.has(mention.name || '')
  )
}

// An addressee that is an account rather than a collection. `followersUrl` is
// the author's own followers URL when known (see getVisibility).
const isActorRecipient = (recipient: string, followersUrl?: string | null) =>
  recipient !== ACTIVITY_STREAM_PUBLIC &&
  recipient !== ACTIVITY_STREAM_PUBLIC_COMPACT &&
  !isFollowersCollection(recipient, followersUrl)

// Who a direct reply in a direct thread goes to besides the accounts its text
// mentions: the parent's author, as Mastodon addresses the in-reply-to account.
// The parent's other recipients are NOT copied, so someone the author left out
// of the text does not receive it (clients pre-fill every participant's
// mention). A self-reply has no other author; when its text names nobody it
// keeps the parent's own recipients instead of going to nobody. The current
// actor is never one of them.
const getDirectThreadRecipients = (
  actor: Actor,
  mentionHrefs: string[],
  replyStatus: Status
): string[] => {
  if (replyStatus.actorId !== actor.id) return [replyStatus.actorId]
  if (mentionHrefs.some((href) => href !== actor.id)) return []
  return [...new Set([...replyStatus.to, ...replyStatus.cc])].filter(
    (recipient) =>
      recipient !== actor.id &&
      isActorRecipient(
        recipient,
        getTrustedFollowersUrl(
          replyStatus.actorId,
          replyStatus.actor?.followersUrl
        )
      )
  )
}

export const getMentionTagsForStatus = ({
  mentions,
  currentActor,
  replyStatus,
  effectiveVisibility,
  replyVisibility
}: {
  mentions: Mention[]
  currentActor: Actor
  replyStatus: Status | null
  effectiveVisibility: MastodonVisibility
  replyVisibility: MastodonVisibility | null
}): Mention[] => {
  if (
    effectiveVisibility !== 'direct' ||
    !replyStatus ||
    replyVisibility !== 'direct'
  ) {
    return mentions
  }

  const mentionsByHref = new Map(
    mentions.map((mention) => [mention.href, mention])
  )
  const inheritedActorIds = getDirectThreadRecipients(
    currentActor,
    mentions.map((mention) => mention.href),
    replyStatus
  )

  for (const actorId of inheritedActorIds) {
    if (mentionsByHref.has(actorId)) continue

    mentionsByHref.set(actorId, {
      type: 'Mention',
      href: actorId,
      name: getMentionFromActorID(actorId, true)
    })
  }

  return [...mentionsByHref.values()]
}

/**
 * Scans status text for `:shortcode:` tokens, resolves them against the
 * instance's enabled custom-emoji set, and persists matching `emoji` domain
 * Tags for the status. These tags drive local rendering
 * (`convertEmojisToImages`) and federate as ActivityPub `Emoji` tags
 * (`getEmojiFromTag`). Disabled emoji are ignored; `visible_in_picker` is not
 * considered so a hand-typed non-picker emoji still federates (matching
 * Mastodon). Returns the number of emoji tags persisted.
 */
export const persistEmojiTagsForStatus = async ({
  database,
  statusId,
  text
}: {
  database: Database
  statusId: string
  text: string | string[]
}): Promise<number> => {
  const combinedText = Array.isArray(text) ? text.join(' ') : text
  const customEmojis = await database.getCustomEmojis()
  const emojiTags = getEmojiTags(combinedText, customEmojis)
  await settleAll(
    emojiTags.map((emojiTag) =>
      database.createTag({
        statusId,
        name: emojiTag.name,
        value: emojiTag.value,
        type: 'emoji'
      })
    )
  )
  return emojiTags.length
}

/**
 * Determines the 'to' recipients based on visibility and reply context.
 *
 * Visibility rules for 'to':
 * - public: [Public]
 * - unlisted: [followersUrl]
 * - private: [followersUrl]
 * - direct: [specific recipients from mentions], plus the parent author on
 *   replies in a direct thread (see getDirectThreadRecipients)
 *
 * When replying, inherits visibility from the parent status if not specified.
 * The current actor is never addressed (Mastodon skips self-mentions).
 */
export const statusRecipientsTo = (
  actor: Actor,
  mentions: Mention[],
  replyStatus: Status | null,
  visibility: MastodonVisibility = 'public',
  replyVisibility: MastodonVisibility | null = getVisibilityFromReplyStatus(
    replyStatus
  )
): string[] => {
  const mentionHrefs = mentions
    .map((item) => item.href)
    .filter((href) => href !== actor.id)
  // A direct reply goes to the accounts its text mentions, plus the parent's
  // author when the parent is itself direct. Explicit direct recipients stay
  // isolated from public or followers audiences on the parent.
  if (visibility === 'direct') {
    const recipients = [...mentionHrefs]
    if (replyStatus && replyVisibility === 'direct') {
      recipients.push(
        ...getDirectThreadRecipients(actor, mentionHrefs, replyStatus)
      )
    }
    return [...new Set(recipients)] // Remove duplicates
  }

  // For public visibility
  if (visibility === 'public') {
    if (replyStatus) {
      return [ACTIVITY_STREAM_PUBLIC, actor.followersUrl]
    }
    return [ACTIVITY_STREAM_PUBLIC]
  }

  // For unlisted and private, use followers URL
  // (unlisted = followers in 'to', public in 'cc')
  // (private = followers in 'to', nothing public)
  // When replying, also include the original author so they receive the reply
  // (not on a self-reply: the followers collection is its audience).
  if (replyStatus && replyStatus.actorId !== actor.id) {
    return [...new Set([actor.followersUrl, replyStatus.actorId])]
  }
  return [actor.followersUrl]
}

/**
 * Determines the 'cc' recipients based on visibility and reply context.
 *
 * Visibility rules for 'cc':
 * - public: [followersUrl, ...mentions]
 * - unlisted: [Public, ...mentions]
 * - private: [...mentions only]
 * - direct: [] (every direct recipient is in 'to')
 *
 * The current actor is never addressed.
 */
export const statusRecipientsCC = (
  actor: Actor,
  mentions: Mention[],
  replyStatus: Status | null,
  visibility: MastodonVisibility = 'public',
  replyVisibility: MastodonVisibility | null = getVisibilityFromReplyStatus(
    replyStatus
  ),
  communityActorId: string | null = null
): string[] => {
  const mentionHrefs = mentions
    .map((item) => item.href)
    .filter((href) => href !== actor.id)
  // A reply in a community (FEP-1b12) is also addressed to the community actor
  // so its inbox gets it and the group can redistribute it. Never for
  // followers-only or direct replies: those must not reach a public group.
  const communityHrefs =
    communityActorId && (visibility === 'public' || visibility === 'unlisted')
      ? [communityActorId]
      : []

  if (visibility === 'direct') {
    return []
  }

  // For private (followers only), only include mentions
  if (visibility === 'private') {
    return mentionHrefs
  }

  // For unlisted, put Public in cc instead of to
  if (visibility === 'unlisted') {
    return [
      ...new Set([ACTIVITY_STREAM_PUBLIC, ...communityHrefs, ...mentionHrefs])
    ]
  }

  // For public, followers in cc along with mentions
  return [...new Set([actor.followersUrl, ...communityHrefs, ...mentionHrefs])]
}

/**
 * Derives visibility from a reply status for consistent threading.
 * If the parent is more restrictive, the reply should match.
 */
export const getVisibilityFromReplyStatus = (
  replyStatus: Status | null
): MastodonVisibility | null => {
  if (!replyStatus) return null
  // The parent author's own followers URL counts as a followers collection
  // (see getVisibility), so a followers-only parent is not mistaken for a
  // direct one.
  return getStatusVisibility(replyStatus)
}

/**
 * Computes the mention sets for a status write (create or edit) given its
 * reply parent and visibility:
 * - `recipientMentions`: addressed in `to`/`cc` (explicit-only on a direct
 *   reply to a non-direct parent so the parent author is not pulled in)
 * - `mentionTags`: persisted as `mention` tags (adds inherited direct-thread
 *   recipients when replying inside a direct thread)
 * - `notificationMentions`: candidates for mention notifications
 */
export const resolveStatusMentions = async ({
  text,
  currentActor,
  replyStatus,
  visibility
}: {
  text: string
  currentActor: Actor
  replyStatus: Status | null
  visibility?: MastodonVisibility
}) => {
  const mentions = await getMentions({ text, currentActor, replyStatus })
  const explicitMentions = getExplicitMentions(text, mentions)
  const replyVisibility = getVisibilityFromReplyStatus(replyStatus)
  const effectiveVisibility = visibility ?? replyVisibility ?? 'public'
  const recipientMentions =
    effectiveVisibility === 'direct' &&
    replyStatus &&
    replyVisibility !== 'direct'
      ? explicitMentions
      : mentions
  const mentionTags = getMentionTagsForStatus({
    mentions,
    currentActor,
    replyStatus,
    effectiveVisibility,
    replyVisibility
  })
  const notificationMentions =
    effectiveVisibility === 'direct' &&
    replyStatus &&
    replyVisibility === 'direct'
      ? mentionTags
      : recipientMentions

  return {
    mentions,
    explicitMentions,
    replyVisibility,
    effectiveVisibility,
    recipientMentions,
    mentionTags,
    notificationMentions
  }
}

// The language a new status is declared in: the request's own (as sent, when
// it looks like a language code), else
// the author's posting language, else the instance default (Mastodon:
// options[:language] -> preferred_posting_language -> default locale).
export const resolveDeclaredLanguage = async ({
  database,
  actorId,
  language
}: {
  database: Database
  actorId: string
  language?: string | null
}): Promise<string> => {
  const requested = parseLanguageCode(language)
  if (requested) return requested
  const settings = await database.getActorSettings({ actorId })
  return getPostingLanguage(settings?.defaultLanguage)
}

interface CreateNoteFromUserInputParams {
  text: string
  summary?: string | null
  replyNoteId?: string
  // The status id (URL) this note quotes, already resolved and authorized by the
  // caller (the route enforces visibility + canQuoteStatus). Omitted for
  // non-quoting posts.
  quotedStatusId?: string
  // Who may quote THIS status (persisted in the content blob).
  quoteApprovalPolicy?: QuoteApprovalPolicy
  currentActor: Actor
  attachments?: PostBoxAttachment[]
  fitnessFileId?: string
  visibility?: MastodonVisibility
  sensitive?: boolean
  language?: string | null
  // The registered OAuth client (Mastodon "application") that authored the
  // status, when created via an app token. Omitted for web-session creates.
  application?: { name: string; website: string | null }
  // Backdate the status (ms since epoch); omitted means now. The publicId is
  // minted from this time so id order keeps matching createdAt order.
  createdAt?: number
  idempotency?: { key: string; contentHash: string }
  // Whether to cross-post to the author's linked Bluesky account. Omitted
  // means the account's crosspostByDefault.
  blueskyCrosspost?: boolean
  database: Database
}
export const createNoteFromUserInput = async ({
  text,
  summary,
  replyNoteId,
  quotedStatusId,
  quoteApprovalPolicy,
  currentActor,
  attachments = [],
  fitnessFileId,
  visibility,
  sensitive = false,
  language: requestedLanguage = null,
  application,
  createdAt,
  idempotency,
  blueskyCrosspost,
  database
}: CreateNoteFromUserInputParams) =>
  withSpan('actions', 'createNoteFromUser', { text, replyNoteId }, async () => {
    if (idempotency) {
      const existing = await resolveExistingIdempotentStatus({
        database,
        actorId: currentActor.id,
        idempotency,
        blueskyCrosspost
      })
      if (existing) return existing as StatusNote
    }
    // Subject hashtags are part of the post: appended here, before the text is
    // stored and before its hashtags are extracted below, so they are rendered,
    // federated and counted like tags the author typed.
    const subjectMediaIds = attachments
      .map((attachment) => attachment.id)
      .filter((id): id is string => Boolean(id))
    // The request was validated against `posts.maxCharacters` before this
    // runs, so appended tags are held to the same limit (or the stored post
    // could no longer be edited).
    const maxCharacters =
      subjectMediaIds.length > 0
        ? (await getResolvedServerSettings(database)).posts.maxCharacters
        : undefined
    text = await appendSubjectHashtags({
      database,
      accountId: currentActor.account?.id,
      actorId: currentActor.id,
      text,
      mediaIds: subjectMediaIds,
      maxCharacters
    })

    const language = await resolveDeclaredLanguage({
      database,
      actorId: currentActor.id,
      language: requestedLanguage
    })

    const fitnessFile = fitnessFileId
      ? await database.getFitnessFile({ id: fitnessFileId })
      : null

    if (
      fitnessFileId &&
      (!fitnessFile ||
        fitnessFile.actorId !== currentActor.id ||
        Boolean(fitnessFile.statusId))
    ) {
      return null
    }

    const replyStatus = replyNoteId
      ? await database.getStatus({ statusId: replyNoteId, withReplies: false })
      : null
    // A reply whose parent is gone (deleted before a scheduled reply fired) is
    // refused, never posted as a top-level status with a wider audience.
    if (replyNoteId && !replyStatus) return null
    // A reply inherits its parent's audience (a direct reply copies the
    // parent's recipients), so the author must be able to read the parent.
    // Request routes check this up front; this covers every other caller,
    // including a scheduled reply published long after it was authorized.
    if (
      replyStatus &&
      !(await canActorReadStatus({
        database,
        status: replyStatus,
        currentActor
      }))
    ) {
      return null
    }

    const postId = generatePublicId(createdAt)
    const statusId = getLocalStatusId({
      actorId: currentActor.id,
      statusId: postId
    })
    const {
      explicitMentions,
      replyVisibility,
      effectiveVisibility,
      recipientMentions,
      mentionTags,
      notificationMentions
    } = await resolveStatusMentions({
      text,
      currentActor,
      replyStatus,
      visibility
    })
    const isReplyingToDirectThread = replyStatus && replyVisibility === 'direct'
    if (
      effectiveVisibility === 'direct' &&
      explicitMentions.length === 0 &&
      !isReplyingToDirectThread
    ) {
      return null
    }
    const shouldNotifyReply =
      Boolean(replyStatus) &&
      !(
        effectiveVisibility === 'direct' &&
        replyStatus &&
        replyVisibility !== 'direct'
      )

    // Replies to a community's post stay in that community (public and
    // unlisted only; see statusRecipientsCC).
    const communityActorId = await getCommunityForNewReply({
      database,
      replyStatus,
      visibility: effectiveVisibility
    })

    const to = statusRecipientsTo(
      currentActor,
      recipientMentions,
      replyStatus,
      effectiveVisibility,
      replyVisibility
    )
    const cc = statusRecipientsCC(
      currentActor,
      recipientMentions,
      replyStatus,
      effectiveVisibility,
      replyVisibility,
      communityActorId
    )

    const finishInFlight = trackInFlightStatusCreation(statusId)
    let createdStatus: Status
    let isNew = true
    try {
      const createParams = {
        id: statusId,
        url: `https://${currentActor.domain}/${getMention(currentActor)}/${postId}`,
        publicId: postId,

        actorId: currentActor.id,

        text,
        summary: summary?.trim() || null,

        to,
        cc,

        reply: replyStatus?.id || '',
        // A sensitized actor's new statuses are forced sensitive at creation, so
        // the flag is persisted and federated copies inherit it (Admin moderation).
        sensitive: sensitive || Boolean(currentActor.sensitizedAt),
        language,
        quoteApprovalPolicy,
        applicationName: application?.name ?? null,
        applicationWebsite: application?.website ?? null,
        createdAt,
        ...(idempotency ? { idempotency } : {})
      }
      if (idempotency) {
        const result = await database.createNoteWithResult(createParams)
        createdStatus = result.status
        isNew = result.isNew
      } else {
        createdStatus = await database.createNote(createParams)
      }
    } catch (error) {
      finishInFlight()
      throw error
    }

    if (!isNew && idempotency) {
      finishInFlight()
      const existing = await loadIdempotentStatus({
        database,
        actorId: currentActor.id,
        key: idempotency.key,
        statusId: createdStatus.id,
        blueskyCrosspost
      })
      // The winner's create failed and was discarded; the client retries.
      if (!existing) {
        throw new Error('Concurrent create with this Idempotency-Key failed')
      }
      return existing as StatusNote
    }

    // Completion steps: without any of them the post is incomplete, so a
    // failure discards it and fails the request. Nothing is queued before they
    // all succeed: the publish after them is the commit point. Best-effort
    // steps log their failure and carry on.
    let status: StatusNote
    let remoteQuoteRequest = false
    let localQuotedAuthorId: string | null = null
    let publishError: unknown = null
    const hashtags = getHashtags(text, currentActor.domain)
    try {
      try {
        // Quote handling (FEP-044f). The caller has already authorized the
        // quote (visibility + canQuoteStatus), so record the edge here and
        // drive the handshake after the publish. Doing this before the final
        // status re-fetch means the returned status (and the federated note)
        // already carry the quote edge.
        if (quotedStatusId) {
          const quotedStatus = await database.getStatus({
            statusId: quotedStatusId,
            withReplies: false
          })
          if (quotedStatus) {
            const quotedAuthorId = getOriginalStatus(quotedStatus).actorId
            if (quotedStatus.isLocalActor) {
              // We host the quoted author (FEP same-authority shortcut):
              // approve immediately, no QuoteRequest handshake.
              await database.createStatusQuote({
                statusId,
                quotedStatusId,
                state: 'accepted'
              })
              if (quotedAuthorId !== currentActor.id) {
                localQuotedAuthorId = quotedAuthorId
              }
            } else {
              // Remote quoted author: create a pending edge; the QuoteRequest
              // handshake below lets their Accept/Reject settle it.
              await database.createStatusQuote({
                statusId,
                quotedStatusId,
                state: 'pending',
                quoteRequestId: `${statusId}#quote-request`
              })
              remoteQuoteRequest = true
            }
          }
        }

        // Content-detected language, stored separately from the declared
        // `language` above so the Translate gate can fall back to it when the
        // author's declared/default language doesn't match what they actually
        // wrote.
        await runBestEffortStep(statusId, 'detected language', () =>
          persistDetectedLanguage({
            database,
            statusId,
            text,
            declaredLanguage: requestedLanguage
          })
        )

        // Tags must be persisted before timeline rules run so that
        // notifyRemoteReplyAndMention can verify mentions via tags rather than
        // text content.
        await settleAll([
          ...mentionTags.map((mention) =>
            database.createTag({
              statusId,
              name: mention.name || '',
              value: mention.href,
              type: 'mention'
            })
          ),
          ...hashtags.map((hashtag) =>
            database.createTag({
              statusId,
              name: hashtag.name,
              value: hashtag.value,
              type: 'hashtag',
              skipSearchIndex: true
            })
          )
        ])

        // Before the publish: the federated note carries its emoji tags, and
        // a note sent without them would show raw :shortcode: text for good.
        await persistEmojiTagsForStatus({
          database,
          statusId,
          text: [text, summary ?? '', ...attachments.map((a) => a.name || '')]
        })

        // The file, placeholder and focal point are read back from the owner's
        // own media rows, so an attachment takes the photo's live render rather
        // than whatever file the caller passed in.
        const ownedAttachments = await resolveOwnedAttachments({
          database,
          currentActor,
          attachments
        })

        // A backdated status's attachments are backdated with it.
        const attachmentsCreatedAt = createdAt ?? Date.now()
        await settleAll([
          addStatusToTimelines(database, createdStatus),
          ...ownedAttachments.map(({ attachment, metadata }, index) => {
            // Link the attachment to a media row only when that row belongs
            // to the author's account. Today's callers pass ids already
            // resolved to the actor's own media rows, but
            // `attachments.mediaId` is read as proof the media's owner
            // published it (the public details endpoint relies on it), so an
            // id that did not resolve to an owned row is still written
            // without a link.
            const ownedMetadata = metadata ?? undefined
            return database.createAttachment({
              // The inserts run in parallel, so without a distinct, increasing
              // createdAt every attachment of the status would share one
              // timestamp and reads (createdAt, then random id) would shuffle
              // them. base + index ms preserves the author's order.
              createdAt: attachmentsCreatedAt + index,
              actorId: currentActor.id,
              statusId,
              mediaType: attachment.mediaType,
              url: attachment.url,
              width: attachment.width,
              height: attachment.height,
              name: attachment.name,
              ...(ownedMetadata ? { mediaId: String(attachment.id) } : {}),
              ...(ownedMetadata ?? EMPTY_ATTACHMENT_MEDIA_METADATA)
            })
          })
        ])

        // The status's search text holds its attachments' alt text and
        // species; linking a fitness file indexes the status itself.
        if (fitnessFile) {
          await database.updateFitnessFileStatus(fitnessFile.id, statusId)
        } else if (ownedAttachments.length > 0) {
          await runBestEffortStep(statusId, 'search index', () =>
            database.indexStatusSearchDocument({ statusId })
          )
        }

        const hydratedStatus = (await database.getStatus({
          statusId,
          withReplies: false
        })) as StatusNote | null
        if (!hydratedStatus) {
          throw new Error('The created status could not be loaded')
        }
        status = hydratedStatus
      } catch (error) {
        throw await discardFailedStatusCreate({
          database,
          actorId: currentActor.id,
          statusId,
          idempotency,
          error
        })
      }

      // After every completion step, so a discarded post was never counted,
      // and before the publish, which on the in-process queue runs the whole
      // fan-out inline: a request that dies there still leaves a counted
      // post, which a retry sends and a later delete decrements.
      await runBestEffortStep(
        statusId,
        'hashtag counters and search',
        async () => {
          // The count is served to anonymous /tags/<tag> visitors; a
          // followers-only or direct post must not move it.
          if (isPublicOrUnlisted({ to, cc })) {
            await Promise.all(
              hashtags.map((hashtag) =>
                database.increaseHashtagCounter({ hashtag: hashtag.name })
              )
            )
          }
          if (hashtags.length > 0) {
            await database.indexHashtagSearchDocuments({
              hashtags: hashtags.map((hashtag) => hashtag.name)
            })
          }
        }
      )

      try {
        await publishCreatedStatus({
          database,
          actor: currentActor,
          actorId: currentActor.id,
          status,
          fitnessFileId: fitnessFile?.id,
          blueskyCrosspost,
          idempotency
        })
      } catch (error) {
        publishError = error
      }
    } finally {
      // After the key state is written, so a waiting retry reads it.
      finishInFlight()
    }

    // Best-effort steps after the publish, so a discarded post never reached
    // them. When a non-idempotent publish failed, still try to enqueue the
    // cross-post (idempotent creates leave it for the retry that recovers the
    // publish so a downed queue does not freeze the cross-post as failed).
    if (!fitnessFile && !idempotency && publishError) {
      await runBestEffortStep(statusId, 'Bluesky cross-post', () =>
        enqueueBlueskyCrosspost(database, {
          actor: currentActor,
          status,
          wanted: blueskyCrosspost
        })
      )
    }

    if (remoteQuoteRequest && quotedStatusId) {
      const quoteRequestId = `${statusId}#quote-request`
      await runBestEffortStep(statusId, 'quote request enqueue', () =>
        getQueue().publish({
          id: getHashFromString(quoteRequestId),
          name: SEND_QUOTE_REQUEST_JOB_NAME,
          data: { actorId: currentActor.id, statusId, quotedStatusId }
        })
      )
    }

    await runBestEffortStep(statusId, 'notifications', () =>
      notifyStatusRecipients({
        database,
        currentActor,
        status,
        quotedStatusId,
        localQuotedAuthorId,
        replyStatus,
        shouldNotifyReply,
        notificationMentions
      })
    )

    // Post alerts, as a job. A post with a fitness file alerts when its
    // processing job first publishes it (processFitnessFileJob), not here.
    if (!fitnessFile) {
      await runBestEffortStep(statusId, 'post alerts', () =>
        queuePostAlert({ database, status })
      )
    }

    // Scheduled AFTER the send/process job is published, because on the default
    // in-process queue `publish` runs the handler inline — so doing this first
    // made a link post wait on a third-party fetch before it federated. It never
    // throws (see syncStatusLinkPreview).
    const { linkPreview } = await syncStatusLinkPreview({ database, status })

    if (publishError) throw publishError
    if (linkPreview && status.type === StatusType.enum.Note) {
      return { ...status, linkPreview }
    }
    return status
  })

// Creates the quote, reply and mention notifications of a new status and
// dispatches their push/email alerts (fire-and-forget).
const notifyStatusRecipients = async ({
  database,
  currentActor,
  status,
  quotedStatusId,
  localQuotedAuthorId,
  replyStatus,
  shouldNotifyReply,
  notificationMentions
}: {
  database: Database
  currentActor: Actor
  status: StatusNote
  quotedStatusId?: string
  localQuotedAuthorId: string | null
  replyStatus: Status | null
  shouldNotifyReply: boolean
  notificationMentions: Mention[]
}) => {
  const statusId = status.id
  if (localQuotedAuthorId && quotedStatusId) {
    const quoteNotification = await createNotificationWithPolicy(database, {
      actorId: localQuotedAuthorId,
      type: NotificationType.enum.quote,
      sourceActorId: currentActor.id,
      statusId,
      groupKey: `quote:${quotedStatusId}`
    })
    if (quoteNotification && !quoteNotification.filtered) {
      // Fire-and-forget (sendNotificationAlerts handles its own errors):
      // alert delivery must not fail the create action.
      sendNotificationAlerts({
        database,
        actorId: localQuotedAuthorId,
        sourceActorId: currentActor.id,
        sourceActor: currentActor,
        statusId,
        events: [
          {
            type: NotificationType.enum.quote,
            notificationId: quoteNotification.id
          }
        ]
      })
    }
  }

  const eligibleNotificationActorIds = await getNotificationEligibleActorIds(
    database,
    [
      ...(shouldNotifyReply && replyStatus ? [replyStatus.actorId] : []),
      ...notificationMentions.map((mention) => mention.href)
    ],
    currentActor.id
  )

  // Map actorId → notification promise so we can gate alert dispatch on the verdict.
  const notificationEntries: Array<
    [string, ReturnType<typeof createNotificationWithPolicy>]
  > = []

  // Create reply notification if this is a reply
  const replyNotifiedActorId =
    shouldNotifyReply &&
    replyStatus &&
    eligibleNotificationActorIds.has(replyStatus.actorId)
      ? replyStatus.actorId
      : null
  if (replyNotifiedActorId && replyStatus) {
    notificationEntries.push([
      replyNotifiedActorId,
      createNotificationWithPolicy(database, {
        actorId: replyNotifiedActorId,
        type: NotificationType.enum.reply,
        sourceActorId: currentActor.id,
        statusId,
        groupKey: `reply:${replyStatus.id}`
      })
    ])
  }

  // Create mention notifications
  for (const mention of notificationMentions) {
    const mentionedActorId = mention.href
    // A reply that also mentions the parent author is a single event: the reply
    // notification above already covers them, so skip the duplicate mention one.
    if (mentionedActorId === replyNotifiedActorId) {
      continue
    }
    // Don't create notification for self-mentions
    if (eligibleNotificationActorIds.has(mentionedActorId)) {
      notificationEntries.push([
        mentionedActorId,
        createNotificationWithPolicy(database, {
          actorId: mentionedActorId,
          type: NotificationType.enum.mention,
          sourceActorId: currentActor.id,
          statusId,
          groupKey: `mention:${statusId}`
        })
      ])
    }
  }

  // Only send push/email alerts for notifications that were accepted (non-null, filtered=false).
  const notificationResults = await Promise.all(
    notificationEntries.map(([, p]) => p)
  )
  const alertActorIds = new Set(
    notificationEntries
      .filter((_, i) => {
        const n = notificationResults[i]
        return n && !n.filtered
      })
      .map(([actorId]) => actorId)
  )
  // Map each alerted actor to its accepted notification id so the Mastodon Web
  // Push payload can carry `notification_id`. Each actor has at most one
  // accepted notification here (reply and mention to the same actor are deduped
  // above), so a last-write-wins map is sufficient.
  const notificationIdByActorId = new Map<string, string>()
  notificationEntries.forEach(([actorId], i) => {
    const n = notificationResults[i]
    if (n && !n.filtered) {
      notificationIdByActorId.set(actorId, n.id)
    }
  })

  // Dispatch notification alerts (push + email) per target, fire-and-forget.
  // Uses the fetched status (with actor info) to build email content.
  const seenActorIds = new Set<string>()

  if (
    shouldNotifyReply &&
    replyStatus &&
    alertActorIds.has(replyStatus.actorId)
  ) {
    seenActorIds.add(replyStatus.actorId)
    database
      .getActorFromId({ id: replyStatus.actorId })
      // A failed actor lookup only skips the email content; the push alert
      // must still be dispatched.
      .catch(() => null)
      .then(async (targetActor) =>
        sendNotificationAlerts({
          database,
          actorId: replyStatus.actorId,
          sourceActorId: currentActor.id,
          sourceActor: currentActor,
          statusId,
          events: [
            {
              type: NotificationType.enum.reply,
              notificationId: notificationIdByActorId.get(replyStatus.actorId),
              emailContent: isLocalAccountActor(targetActor)
                ? {
                    recipientEmail: targetActor.account.email,
                    ...buildReplyEmail({
                      recipient: targetActor,
                      brand: await resolveActorEmailBrand(
                        database,
                        targetActor
                      ),
                      actor: currentActor,
                      status
                    })
                  }
                : undefined
            }
          ]
        })
      )
      .catch(() => undefined)
  }

  for (const mention of notificationMentions) {
    const mentionedActorId = mention.href
    if (
      !seenActorIds.has(mentionedActorId) &&
      alertActorIds.has(mentionedActorId)
    ) {
      seenActorIds.add(mentionedActorId)
      database
        .getActorFromId({ id: mentionedActorId })
        // A failed actor lookup only skips the email content; the push alert
        // must still be dispatched.
        .catch(() => null)
        .then(async (targetActor) =>
          sendNotificationAlerts({
            database,
            actorId: mentionedActorId,
            sourceActorId: currentActor.id,
            sourceActor: currentActor,
            statusId,
            events: [
              {
                type: NotificationType.enum.mention,
                notificationId: notificationIdByActorId.get(mentionedActorId),
                emailContent: await buildMentionNotificationEmailContent({
                  database,
                  targetActor,
                  sourceActor: currentActor,
                  status
                })
              }
            ]
          })
        )
        .catch(() => undefined)
    }
  }
}

const buildMentionNotificationEmailContent = async ({
  database,
  targetActor,
  sourceActor,
  status
}: {
  database: Database
  targetActor: Actor | null | undefined
  sourceActor: Actor
  status: StatusNote
}) => {
  if (!isLocalAccountActor(targetActor)) return undefined
  return {
    recipientEmail: targetActor.account.email,
    ...buildMentionEmail({
      recipient: targetActor,
      brand: await resolveActorEmailBrand(database, targetActor),
      actor: sourceActor,
      status
    })
  }
}

/**
 * Creates mention notifications and dispatches push/email alerts for local,
 * eligible actors newly mentioned by a status edit. Never creates reply
 * notifications, and skips any actor who already has a `mention:<statusId>`
 * notification for this status so partial-failure retries cannot double-notify.
 */
export const notifyNewLocalMentions = async ({
  database,
  currentActor,
  status,
  mentions
}: {
  database: Database
  currentActor: Actor
  status: StatusNote
  mentions: Mention[]
}): Promise<void> => {
  const statusId = status.id
  const candidateIds = [
    ...new Set(
      mentions
        .map((mention) => mention.href)
        .filter((actorId) => actorId !== currentActor.id)
    )
  ]
  if (candidateIds.length === 0) return

  const resolvedActors = await Promise.all(
    candidateIds.map((id) => database.getActorFromId({ id }))
  )
  const localActorsById = new Map<string, Actor>()
  for (const actor of resolvedActors) {
    if (actor?.privateKey) {
      localActorsById.set(actor.id, actor)
    }
  }
  const localActorIds = candidateIds.filter((id) => localActorsById.has(id))
  if (localActorIds.length === 0) return

  const eligibleActorIds = await getNotificationEligibleActorIds(
    database,
    localActorIds,
    currentActor.id
  )
  if (eligibleActorIds.size === 0) return

  const groupKey = `mention:${statusId}`
  const toNotifyIds: string[] = []
  for (const actorId of localActorIds) {
    if (!eligibleActorIds.has(actorId)) continue
    if (await hasMentionNotification({ database, actorId, statusId })) {
      continue
    }
    toNotifyIds.push(actorId)
  }
  if (toNotifyIds.length === 0) return

  const notifications = await Promise.all(
    toNotifyIds.map((actorId) =>
      createNotificationWithPolicy(database, {
        actorId,
        type: NotificationType.enum.mention,
        sourceActorId: currentActor.id,
        statusId,
        groupKey
      })
    )
  )

  await Promise.all(
    toNotifyIds.map(async (actorId, index) => {
      const notification = notifications[index]
      if (!notification || notification.filtered) return
      const emailContent = await buildMentionNotificationEmailContent({
        database,
        targetActor: localActorsById.get(actorId),
        sourceActor: currentActor,
        status
      })
      sendNotificationAlerts({
        database,
        actorId,
        sourceActorId: currentActor.id,
        sourceActor: currentActor,
        statusId,
        events: [
          {
            type: NotificationType.enum.mention,
            notificationId: notification.id,
            emailContent
          }
        ]
      })
    })
  )
}
