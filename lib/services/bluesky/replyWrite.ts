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
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { BlueskyActionError } from './actionErrors'
import {
  BlueskyHostedAccountInactiveError,
  BlueskyRequestError,
  BlueskySessionEndedError,
  BlueskyUnexpectedAnswerError,
  getBlueskyAgent
} from './agent'
import { getPublicPosts } from './appview'
import { BLUESKY_NOT_ALLOWED_MESSAGE, isBlueskyAllowed } from './policy'
import {
  POST_COLLECTION,
  createOrRecoverPostRecord,
  isRetryableBlueskyWriteError
} from './postRecord'
import {
  type BlueskyPostView,
  parseAtUri,
  parseBlueskyPostView,
  storeBlueskyPostView
} from './records'
import { blueskyReplyFailedGroupKey } from './replyFailedGroupKey'
import { withReplyLock } from './replyLock'

// A write still not done after this gets one last attempt from the sweep; if
// Bluesky cannot be reached for that one either, the reply is removed and its
// author told. Its job's retries are long over by then.
export const BLUESKY_REPLY_WRITE_GIVE_UP_MS = 30 * 60 * 1000
// A pending write whose job may never have been queued (or was lost) is
// queued again once it has not moved for this long.
export const BLUESKY_REPLY_WRITE_REQUEUE_MS = 2 * 60 * 1000
// Finished rows are kept this long: a failed one holds the text its
// notification shows.
export const BLUESKY_REPLY_WRITE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export const BLUESKY_REPLY_NOT_LINKED_MESSAGE =
  'Your Bluesky account is no longer linked.'
export const BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE =
  'A different Bluesky account is linked now.'
export const BLUESKY_REPLY_SESSION_ENDED_MESSAGE =
  'Your Bluesky sign-in ended. Link the account again in Settings › Other networks.'
export const BLUESKY_REPLY_COLLISION_MESSAGE =
  'Bluesky already holds a different post under this reply’s key.'
export const BLUESKY_REPLY_UNEXPECTED_MESSAGE =
  'Bluesky answered in a way this server could not use.'
export const BLUESKY_REPLY_REFUSED_MESSAGE = 'Bluesky did not accept the reply.'
export const BLUESKY_REPLY_TIMED_OUT_MESSAGE =
  'Bluesky did not answer for 30 minutes.'
const MAX_REASON_LENGTH = 300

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
 * job's (a queue drops a job whose id it already holds).
 */
export const enqueueBlueskyReplyWrite = async (
  statusId: string,
  requeuedAt?: number
) => {
  try {
    await getQueue().publish({
      id: getHashFromString(
        `${statusId}#bluesky-reply-write${requeuedAt ? `/${requeuedAt}` : ''}`
      ),
      name: POST_BLUESKY_REPLY_JOB_NAME,
      data: { statusId }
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

const failureReason = (error: unknown): string => {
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
    sendNotificationAlerts({
      database,
      actorId: write.actorId,
      sourceActorId: write.actorId,
      statusId: write.parentStatusId,
      events: [
        { type: 'bluesky_reply_failed', notificationId: notification.id }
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

const writeToPds = async (
  database: Database,
  write: BlueskyReplyWrite,
  // The sweep's last attempt: a transient failure gives up instead of
  // asking for another try.
  lastAttempt = false
) => {
  const attemptId = await database.beginBlueskyReplyWriteAttempt({
    statusId: write.statusId
  })
  // Posted, failed, removed, or another attempt holds it.
  if (!attemptId) return

  let cid: string
  try {
    if (!(await isBlueskyAllowed(database))) {
      throw new BlueskyActionError(BLUESKY_NOT_ALLOWED_MESSAGE)
    }
    const actor = await database.getActorFromId({ id: write.actorId })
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
    ;({ cid } = await createOrRecoverPostRecord(
      agent,
      at.rkey,
      record,
      () => new BlueskyActionError(BLUESKY_REPLY_COLLISION_MESSAGE)
    ))
  } catch (error) {
    if (isPermanentWriteFailure(error)) {
      await failWrite(database, write, failureReason(error), { attemptId })
      return
    }
    if (lastAttempt) {
      await failWrite(database, write, BLUESKY_REPLY_TIMED_OUT_MESSAGE, {
        attemptId
      })
      return
    }
    await database.releaseBlueskyReplyWriteAttempt({
      statusId: write.statusId,
      attemptId
    })
    throw error
  }

  // Outside the try above: the record is on Bluesky now, so a failure here
  // must never remove the reply. The claim is released and the job retried,
  // and the retry adopts the record already written.
  let posted: boolean
  try {
    posted = await database.markBlueskyReplyWritePosted({
      statusId: write.statusId,
      attemptId,
      cid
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
 * The maintenance sweep's part: makes a last attempt at writes still not done
 * after BLUESKY_REPLY_WRITE_GIVE_UP_MS (giving up, removing the reply and
 * telling its author, when Bluesky cannot be reached), queues again the ones that have not moved for a while, and prunes
 * finished rows past their retention.
 */
export const sweepBlueskyReplyWrites = async (
  database: Database,
  now = Date.now()
): Promise<void> => {
  const stale = await database.getStaleBlueskyReplyWrites({
    updatedBefore: now - BLUESKY_REPLY_WRITE_REQUEUE_MS
  })
  for (const write of stale) {
    if (write.createdAt < now - BLUESKY_REPLY_WRITE_GIVE_UP_MS) {
      // One last write rather than a plain give-up: an earlier attempt cut off
      // mid-write may have reached Bluesky, and this one adopts that record
      // instead of telling its author the reply was not posted.
      try {
        await postPendingBlueskyReply(database, write.statusId, true)
      } catch (error) {
        logger.warn({
          message: 'Last Bluesky reply write attempt did not run',
          statusId: write.statusId,
          err: toLoggableError(error)
        })
      }
      continue
    }
    if (write.state === 'pending') {
      await database.touchBlueskyReplyWrite({ statusId: write.statusId })
      await enqueueBlueskyReplyWrite(write.statusId, now)
    } else if (write.updatedAt < now - STALE_BLUESKY_REPLY_ATTEMPT_MS) {
      // An attempt cut off mid-write: the job claims it again and adopts the
      // record if the PDS kept it.
      await enqueueBlueskyReplyWrite(write.statusId, now)
    }
  }
  await database.pruneBlueskyReplyWrites({
    olderThan: now - BLUESKY_REPLY_WRITE_RETENTION_MS
  })
}
