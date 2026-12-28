// Writing a stored Bluesky reply to the author's PDS (PostBlueskyReplyJob).
// The request (reply.ts) stored the reply, addressed to its author only, and
// its `bluesky_reply_writes` row with the exact record and rkey. This writes
// that record, or adopts it when a lost answer left it there, and then makes
// the stored reply public like any Bluesky post. A refusal removes the reply
// and tells its author, with the text, in a `bluesky_reply_failed`
// notification; a transient failure is left to the queue's retries, and the
// maintenance sweep (sweepBlueskyReplyWrites) gives up on a write that is
// still not done after BLUESKY_REPLY_WRITE_GIVE_UP_MS.
import { STALE_BLUESKY_REPLY_ATTEMPT_MS } from '@/lib/database/domains/bluesky/replyWrites'
import type { BlueskyReplyWrite } from '@/lib/database/domains/bluesky/types'
import type { Database } from '@/lib/database/types'
import { POST_BLUESKY_REPLY_JOB_NAME } from '@/lib/jobs/names'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildBlueskyReplyFailedEmail } from '@/lib/services/email/templates/blueskyReplyFailed'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { BlueskyActionError } from './actionErrors'
import {
  type BlueskyAgent,
  BlueskyHostedAccountInactiveError,
  BlueskyRequestError,
  BlueskySessionEndedError,
  BlueskyUnexpectedAnswerError,
  getBlueskyAgent
} from './agent'
import { getPublicPosts } from './appview'
import {
  BLUESKY_CROSSPOST_IMAGE_FORMAT_MESSAGE,
  BLUESKY_CROSSPOST_IMAGE_TOO_LARGE_MESSAGE,
  type CrosspostImage,
  MAX_CROSSPOST_IMAGES,
  QUOTE_EMBED_TYPE,
  QUOTE_WITH_MEDIA_EMBED_TYPE,
  buildImagesEmbed,
  embedMedia,
  isActorUsable,
  uploadImage
} from './crosspost'
import {
  BlueskyImageFormatError,
  BlueskyImageTooLargeError
} from './crosspostText'
import { BLUESKY_NOT_ALLOWED_MESSAGE, isBlueskyAllowed } from './policy'
import {
  POST_COLLECTION,
  createOrRecoverPostRecord,
  findOwnPostRecord,
  isRetryableBlueskyWriteError
} from './postRecord'
import {
  type BlueskyPostView,
  parseAtUri,
  parseBlueskyPostView,
  storeBlueskyPostView
} from './records'
import {
  blueskyReplyFailedGroupKey,
  blueskyWriteKind
} from './replyFailedGroupKey'
import { withReplyLock } from './replyLock'

// A write still not done after this is queued for one last attempt by the
// sweep; if Bluesky cannot be reached for that one either, the reply is
// removed and its author told. Its job's retries are long over by then.
export const BLUESKY_REPLY_WRITE_GIVE_UP_MS = 30 * 60 * 1000
// A pending write whose job may never have been queued (or was lost) is
// queued again once it has not moved for this long.
export const BLUESKY_REPLY_WRITE_REQUEUE_MS = 2 * 60 * 1000
// Finished rows are kept this long: a failed one holds the text its
// notification shows.
export const BLUESKY_REPLY_WRITE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export const BLUESKY_REPLY_NOT_LINKED_MESSAGE =
  'Your Bluesky account is no longer linked.'
export const BLUESKY_REPLY_ACTOR_BLOCKED_MESSAGE =
  'This profile can’t post right now.'
export const BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE =
  'A different Bluesky account is linked now.'
export const BLUESKY_REPLY_SESSION_ENDED_MESSAGE =
  'Your Bluesky sign-in ended. Link the account again in Settings › Other networks.'
export const BLUESKY_REPLY_COLLISION_MESSAGE =
  'Bluesky already holds a different post under this post’s key.'
export const BLUESKY_REPLY_UNEXPECTED_MESSAGE =
  'Bluesky answered in a way this server could not use.'
export const BLUESKY_REPLY_REFUSED_MESSAGE = 'Bluesky did not accept the reply.'
export const BLUESKY_REPLY_TIMED_OUT_MESSAGE =
  'Bluesky did not answer for 30 minutes.'
export const BLUESKY_REPLY_IMAGE_MISSING_MESSAGE =
  'An image in this reply could not be read.'
const MAX_REASON_LENGTH = 300

// A reply's images are uploaded by its job, not by the request: the stored
// record carries this placeholder embed naming the author's media rows (and,
// for a quote, the quoted post's strong ref under `quote`), and the job writes
// the uploaded images in its place. It never reaches a PDS.
export const PENDING_REPLY_IMAGES_TYPE = 'next.activities.pendingReplyImages'

export const readPublicPostByUri = async (
  uri: string
): Promise<BlueskyPostView | null> => {
  const views = await getPublicPosts([uri])
  for (const value of views) {
    const parsed = parseBlueskyPostView(value)
    if (parsed && parsed.uri === uri) return parsed
  }
  return null
}

/**
 * Queues the write; a failure is logged and left to the maintenance sweep. A
 * job queued again carries `requeuedAt`, so its id differs from the first
 * job's (a queue drops a job whose id it already holds). `lastAttempt` gives
 * up, instead of asking for a retry, when Bluesky cannot be reached.
 */
export const enqueueBlueskyReplyWrite = async (
  statusId: string,
  requeuedAt?: number,
  { lastAttempt = false }: { lastAttempt?: boolean } = {}
) => {
  try {
    await getQueue().publish({
      id: getHashFromString(
        `${statusId}#bluesky-reply-write${requeuedAt ? `/${requeuedAt}` : ''}${
          lastAttempt ? '/last' : ''
        }`
      ),
      name: POST_BLUESKY_REPLY_JOB_NAME,
      data: lastAttempt ? { statusId, lastAttempt } : { statusId }
    })
  } catch (error) {
    logger.warn({
      message: 'Could not queue a Bluesky reply write; the sweep will retry',
      statusId,
      err: toLoggableError(error)
    })
  }
}

// Only Bluesky's own refusal (or ours, before writing) gives up on a reply.
// Anything else, a database error included, may pass, so the attempt is
// released for the queue to retry; its retry adopts a record already written.
const isPermanentWriteFailure = (error: unknown): boolean =>
  error instanceof BlueskyActionError ||
  error instanceof BlueskyHostedAccountInactiveError ||
  error instanceof BlueskySessionEndedError ||
  error instanceof BlueskyUnexpectedAnswerError ||
  (error instanceof BlueskyRequestError && !isRetryableBlueskyWriteError(error))

// Bluesky's refusal of a quote that replies to nothing names a quote.
const BLUESKY_QUOTE_REFUSED_MESSAGE = 'Bluesky did not accept the quote.'
const BLUESKY_QUOTE_IMAGE_MISSING_MESSAGE =
  'An image in this quote could not be read.'

const failureReason = (
  error: unknown,
  kind: 'reply' | 'quote' = 'reply'
): string => {
  const reason = replyFailureReason(error)
  if (kind === 'reply') return reason
  if (reason === BLUESKY_REPLY_IMAGE_MISSING_MESSAGE) {
    return BLUESKY_QUOTE_IMAGE_MISSING_MESSAGE
  }
  return reason.startsWith(BLUESKY_REPLY_REFUSED_MESSAGE)
    ? `${BLUESKY_QUOTE_REFUSED_MESSAGE}${reason.slice(BLUESKY_REPLY_REFUSED_MESSAGE.length)}`
    : reason
}

const replyFailureReason = (error: unknown): string => {
  if (error instanceof BlueskyHostedAccountInactiveError) return error.message
  if (error instanceof BlueskySessionEndedError) {
    return BLUESKY_REPLY_SESSION_ENDED_MESSAGE
  }
  if (error instanceof BlueskyUnexpectedAnswerError) {
    return BLUESKY_REPLY_UNEXPECTED_MESSAGE
  }
  if (error instanceof BlueskyActionError) return error.message
  if (error instanceof BlueskyRequestError && error.message) {
    return `${BLUESKY_REPLY_REFUSED_MESSAGE} ${error.message}`.slice(
      0,
      MAX_REASON_LENGTH
    )
  }
  return BLUESKY_REPLY_REFUSED_MESSAGE
}

const notifyFailure = async (database: Database, write: BlueskyReplyWrite) => {
  try {
    const notification = await createNotificationWithPolicy(database, {
      actorId: write.actorId,
      type: 'bluesky_reply_failed',
      // Self-addressed, like a gear reminder: the post it answered is the
      // status, and the write row (named by the group key) holds the text.
      sourceActorId: write.actorId,
      statusId: write.parentStatusId,
      groupKey: blueskyReplyFailedGroupKey(write.statusId)
    })
    if (!notification || notification.filtered) return
    const actor = await database.getActorFromId({ id: write.actorId })
    sendNotificationAlerts({
      database,
      actorId: write.actorId,
      sourceActorId: write.actorId,
      ...(actor ? { sourceActor: actor } : {}),
      statusId: write.parentStatusId,
      events: [
        {
          type: 'bluesky_reply_failed',
          notificationId: notification.id,
          emailContent: actor?.account
            ? {
                recipientEmail: actor.account.email,
                ...buildBlueskyReplyFailedEmail({
                  recipient: actor,
                  brand: await resolveActorEmailBrand(database, actor),
                  reason: write.error ?? BLUESKY_REPLY_REFUSED_MESSAGE,
                  text: write.text,
                  kind: blueskyWriteKind(write.record)
                })
              }
            : undefined
        }
      ]
    })
  } catch (error) {
    logger.error({
      message: 'Could not notify the author of a failed Bluesky reply',
      statusId: write.statusId,
      err: toLoggableError(error)
    })
  }
}

const failWrite = async (
  database: Database,
  write: BlueskyReplyWrite,
  error: string,
  { attemptId }: { attemptId: string }
) => {
  const failed = await database.failBlueskyReplyWrite({
    statusId: write.statusId,
    error,
    attemptId
  })
  if (!failed) return
  logger.warn({
    message: 'Bluesky reply could not be posted; removed and its author told',
    statusId: write.statusId,
    actorId: write.actorId,
    error
  })
  await notifyFailure(database, { ...write, state: 'failed', error })
}

const parseStoredRecord = (record: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(record)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

// Best effort: Bluesky's own view of the reply brings its labels and counts.
// The stored copy is already this record, so nothing is lost without it.
const refreshFromAppView = async (
  database: Database,
  write: BlueskyReplyWrite
) => {
  try {
    const view = await readPublicPostByUri(write.uri)
    if (view && view.at.did === write.did) {
      await storeBlueskyPostView(database, view, { refresh: true })
    }
  } catch (error) {
    logger.info({
      message: 'Bluesky reply posted; AppView copy not read yet',
      statusId: write.statusId,
      err: toLoggableError(error)
    })
  }
}

// The images a stored record's placeholder embed names, uploaded to the
// agent's PDS in order; an empty list when it names none. An image that cannot
// be read or that Bluesky cannot take gives up on the reply.
const uploadPendingImages = async (
  database: Database,
  agent: BlueskyAgent,
  actorId: string,
  record: Record<string, unknown>
): Promise<CrosspostImage[]> => {
  const embed = isRecord(record.embed) ? record.embed : null
  if (embed?.$type !== PENDING_REPLY_IMAGES_TYPE) return []
  const mediaIds = Array.isArray(embed.mediaIds)
    ? embed.mediaIds.filter((id): id is string => typeof id === 'string')
    : []
  const actor = await database.getActorFromId({ id: actorId })
  if (!actor || mediaIds.length === 0) {
    throw new BlueskyActionError(BLUESKY_REPLY_IMAGE_MISSING_MESSAGE)
  }
  const images: CrosspostImage[] = []
  for (const mediaId of mediaIds) {
    const media = await database.getMediaByIdForAccount({
      mediaId,
      accountId: actor.account?.id ?? ''
    })
    let uploaded: CrosspostImage | null
    try {
      uploaded = media
        ? await uploadImage(database, agent, actor, {
            mediaId,
            name: media.description ?? ''
          })
        : null
    } catch (error) {
      if (error instanceof BlueskyImageTooLargeError) {
        throw new BlueskyActionError(BLUESKY_CROSSPOST_IMAGE_TOO_LARGE_MESSAGE)
      }
      if (error instanceof BlueskyImageFormatError) {
        throw new BlueskyActionError(BLUESKY_CROSSPOST_IMAGE_FORMAT_MESSAGE)
      }
      throw error
    }
    if (!uploaded) {
      throw new BlueskyActionError(BLUESKY_REPLY_IMAGE_MISSING_MESSAGE)
    }
    images.push(uploaded)
  }
  return images
}

// The quoted post's strong ref a pending images embed carries, if any.
const pendingQuote = (
  record: Record<string, unknown>
): Record<string, unknown> | null => {
  const embed = isRecord(record.embed) ? record.embed : null
  return embed?.$type === PENDING_REPLY_IMAGES_TYPE && isRecord(embed.quote)
    ? embed.quote
    : null
}

// How many images `record` carries in an images or gallery embed (a quote's
// under its `media`); undefined for a record with neither, or none to read.
const recordImageCount = (
  record: Record<string, unknown> | undefined
): number | undefined => {
  const embed = embedMedia(record?.embed)
  const list =
    embed?.$type === 'app.bsky.embed.images'
      ? embed.images
      : embed?.$type === 'app.bsky.embed.gallery'
        ? embed.items
        : undefined
  return Array.isArray(list) ? list.length : undefined
}

// A PDS that does not know an embed refuses the record with a 400 (a
// duplicate rkey is handled by createOrRecoverPostRecord before this).
const isRecordRefusal = (error: unknown): boolean =>
  error instanceof BlueskyRequestError && error.status === 400

const writeToPds = async (
  database: Database,
  write: BlueskyReplyWrite,
  // The sweep's last-attempt job: a transient failure gives up instead of
  // asking for another try.
  lastAttempt = false
) => {
  const attemptId = await database.beginBlueskyReplyWriteAttempt({
    statusId: write.statusId
  })
  // Posted, failed, removed, or another attempt holds it.
  if (!attemptId) return

  let cid: string
  // The record on Bluesky now: the one sent, or the one an earlier attempt
  // wrote when this one adopts it (a gallery's fallback, perhaps). The reply
  // here keeps only as many images as it carries.
  let written: Record<string, unknown> | undefined
  // Set once the write itself is about to be sent, for the check below.
  let target:
    | { agent: BlueskyAgent; rkey: string; record: Record<string, unknown> }
    | undefined
  // Images are uploaded before every write, retries too: an image that can no
  // longer be read on a retry says nothing about whether an earlier attempt's
  // write landed.
  let uploadingImages = false
  try {
    if (!(await isBlueskyAllowed(database))) {
      throw new BlueskyActionError(BLUESKY_NOT_ALLOWED_MESSAGE)
    }
    const actor = await database.getActorFromId({ id: write.actorId })
    // Suspended, disabled or being deleted since the reply was queued.
    if (actor && !isActorUsable(actor)) {
      throw new BlueskyActionError(BLUESKY_REPLY_ACTOR_BLOCKED_MESSAGE)
    }
    const agent = actor ? await getBlueskyAgent(database, actor) : null
    if (!agent) throw new BlueskyActionError(BLUESKY_REPLY_NOT_LINKED_MESSAGE)
    if (agent.did !== write.did) {
      throw new BlueskyActionError(BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE)
    }
    const at = parseAtUri(write.uri)
    const record = parseStoredRecord(write.record)
    if (!at || at.collection !== POST_COLLECTION || !record) {
      throw new BlueskyActionError(BLUESKY_REPLY_UNEXPECTED_MESSAGE)
    }
    target = { agent, rkey: at.rkey, record }
    const collision = () =>
      new BlueskyActionError(BLUESKY_REPLY_COLLISION_MESSAGE)
    uploadingImages = true
    const images = await uploadPendingImages(
      database,
      agent,
      write.actorId,
      record
    )
    uploadingImages = false
    const quote = pendingQuote(record)
    // A quote's images go beside the quoted post (an older PDS that refuses a
    // gallery there gets the first images, as below).
    const withImages = (list: CrosspostImage[]) =>
      list.length === 0
        ? record
        : {
            ...record,
            embed: quote
              ? {
                  $type: QUOTE_WITH_MEDIA_EMBED_TYPE,
                  record: { $type: QUOTE_EMBED_TYPE, record: quote },
                  media: buildImagesEmbed(list)
                }
              : buildImagesEmbed(list)
          }
    const send = async (sent: Record<string, unknown>) => {
      const result = await createOrRecoverPostRecord(
        agent,
        at.rkey,
        sent,
        collision
      )
      return { cid: result.cid, written: result.value ?? sent }
    }
    try {
      ;({ cid, written } = await send(withImages(images)))
    } catch (error) {
      // An older PDS may not know a gallery: its first images go instead.
      if (images.length <= MAX_CROSSPOST_IMAGES || !isRecordRefusal(error)) {
        throw error
      }
      ;({ cid, written } = await send(
        withImages(images.slice(0, MAX_CROSSPOST_IMAGES))
      ))
    }
  } catch (error) {
    const permanent = isPermanentWriteFailure(error)
    if (!permanent && !lastAttempt) {
      await database.releaseBlueskyReplyWriteAttempt({
        statusId: write.statusId,
        attemptId
      })
      throw error
    }
    // About to give up. An unreadable answer, a transient failure on the last
    // attempt, or an image that failed before a retry's write may hide a write
    // that landed: adopt the record if the PDS holds it rather than tell its
    // author the reply was not posted.
    const mayHaveLanded =
      !permanent ||
      error instanceof BlueskyUnexpectedAnswerError ||
      uploadingImages
    const found =
      target && mayHaveLanded
        ? await findOwnPostRecord(target.agent, target.rkey, target.record)
        : null
    if (!found) {
      await failWrite(
        database,
        write,
        permanent
          ? failureReason(error, blueskyWriteKind(write.record))
          : BLUESKY_REPLY_TIMED_OUT_MESSAGE,
        { attemptId }
      )
      return
    }
    cid = found.cid
    written = found.value
  }

  // Outside the try above: the record is on Bluesky now, so a failure here
  // must never remove the reply. The claim is released and the job retried,
  // and the retry adopts the record already written.
  const imageCount = recordImageCount(written)
  let posted: boolean
  try {
    posted = await database.markBlueskyReplyWritePosted({
      statusId: write.statusId,
      attemptId,
      cid,
      ...(imageCount !== undefined ? { imageCount } : {})
    })
  } catch (error) {
    await database
      .releaseBlueskyReplyWriteAttempt({ statusId: write.statusId, attemptId })
      .catch(() => false)
    throw error
  }
  if (!posted) return

  await refreshFromAppView(database, write)
  await database.deleteBlueskyReplyWrite({ statusId: write.statusId })
}

/**
 * Writes the stored reply `statusId` to its author's PDS. A no-op when the
 * write is done, gone or held by another attempt. Throws only what the queue
 * should retry.
 */
export const postPendingBlueskyReply = async (
  database: Database,
  statusId: string,
  lastAttempt = false
): Promise<void> => {
  const write = await database.getBlueskyReplyWrite({ statusId })
  if (!write || write.state === 'posted' || write.state === 'failed') return
  await withReplyLock(database, { id: write.actorId }, () =>
    writeToPds(database, write, lastAttempt)
  )
}

/**
 * The maintenance sweep's part: queues again the writes that have not moved
 * for a while (as a last attempt once they are past
 * BLUESKY_REPLY_WRITE_GIVE_UP_MS, which removes the reply and tells its author
 * when Bluesky still cannot be reached), and prunes finished rows past their
 * retention. It never writes to Bluesky itself, so a slow PDS cannot hold it
 * (except under the inline NoQueue, where publishing runs each job inline).
 */
export const sweepBlueskyReplyWrites = async (
  database: Database,
  now = Date.now()
): Promise<void> => {
  const stale = await database.getStaleBlueskyReplyWrites({
    updatedBefore: now - BLUESKY_REPLY_WRITE_REQUEUE_MS
  })
  for (const write of stale) {
    // A last attempt rather than a plain give-up: an earlier attempt cut off
    // mid-write may have reached Bluesky, and the job adopts that record
    // instead of telling its author the reply was not posted.
    const lastAttempt = write.createdAt < now - BLUESKY_REPLY_WRITE_GIVE_UP_MS
    if (write.state === 'pending') {
      // Touched, so the next sweep waits for this job before queuing again.
      await database.touchBlueskyReplyWrite({ statusId: write.statusId })
      await enqueueBlueskyReplyWrite(write.statusId, now, { lastAttempt })
    } else if (write.updatedAt < now - STALE_BLUESKY_REPLY_ATTEMPT_MS) {
      // An attempt cut off mid-write: the job claims it again and adopts the
      // record if the PDS kept it.
      await enqueueBlueskyReplyWrite(write.statusId, now, { lastAttempt })
    }
  }
  await database.pruneBlueskyReplyWrites({
    olderThan: now - BLUESKY_REPLY_WRITE_RETENTION_MS
  })
}
