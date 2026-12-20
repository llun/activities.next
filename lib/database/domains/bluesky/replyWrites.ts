// A reply to a Bluesky post is stored here when it is asked for and written to
// the author's PDS afterwards by `PostBlueskyReplyJob`
// (lib/services/bluesky/replyWrite.ts). Its `bluesky_reply_writes` row holds
// the exact record to write under the rkey picked here, so a retry writes or
// adopts the same record and never posts twice.
//
// The stored status carries an empty `bluesky_records.cid` until the PDS
// accepts the record; `markBlueskyReplyWritePosted` sets the real one. A reply
// Bluesky refuses is removed (`failBlueskyReplyWrite`) and its row stays
// `failed`, holding the text for the owner's notification, until it is pruned.
import type { Selectable } from 'kysely'
import crypto from 'node:crypto'

import { upsertBlueskyPost } from '@/lib/database/domains/bluesky/queries'
import type {
  BlueskyReplyWrite,
  BlueskyReplyWriteState,
  CreatePendingBlueskyReplyParams
} from '@/lib/database/domains/bluesky/types'
import { createCompletedIdempotencyKey } from '@/lib/database/domains/idempotency/queries'
import { indexStatusSearchDocumentsByIds } from '@/lib/database/domains/search/statuses'
import { deleteStatusesWithoutReplies } from '@/lib/database/domains/status/deletion'
import { insertStatusRecipients } from '@/lib/database/domains/status/writes'
import { type Db, inTransaction } from '@/lib/database/kysely'
import type { BlueskyReplyWrites } from '@/lib/database/kysely/db'
import { timestampValue } from '@/lib/database/kysely/dialect'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

// A claimed attempt older than this was cut off (the worker died mid-call):
// the next run may claim the row again and adopt whatever the PDS holds.
export const STALE_BLUESKY_REPLY_ATTEMPT_MS = 5 * 60 * 1000

const toBlueskyReplyWrite = (
  row: Selectable<BlueskyReplyWrites>
): BlueskyReplyWrite => ({
  statusId: row.statusId,
  actorId: row.actorId,
  did: row.did,
  uri: row.uri,
  parentStatusId: row.parentStatusId,
  record: row.record,
  text: row.text,
  state: row.state as BlueskyReplyWriteState,
  cid: row.cid ?? null,
  error: row.error ?? null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt
})

export const createPendingBlueskyReply = async (
  db: Db,
  { post, write, quotedStatusId, idempotency }: CreatePendingBlueskyReplyParams
): Promise<string | null> =>
  inTransaction(db, async (trx) => {
    // Only its author reads it until Bluesky has it (markBlueskyReplyWritePosted).
    const stored = await upsertBlueskyPost(trx, {
      ...post,
      addressedTo: [write.actorId]
    })
    // A tombstoned uri, or one already stored: the picked rkey is taken.
    if (!stored?.created) return null
    const now = new Date()
    await trx
      .insertInto('bluesky_reply_writes')
      .values({
        statusId: stored.statusId,
        actorId: write.actorId,
        did: post.did,
        uri: post.uri,
        parentStatusId: write.parentStatusId,
        record: write.record,
        text: write.text,
        state: 'pending',
        createdAt: now,
        updatedAt: now
      })
      .execute()
    // A quote's edge, as a sync of the posted record stores it
    // (setBlueskyPostQuote): the quote card shows it from the start.
    if (quotedStatusId) {
      await trx
        .insertInto('status_quotes')
        .values({
          statusId: stored.statusId,
          quotedStatusId,
          state: 'accepted',
          quoteRequestId: null,
          authorizationUri: null,
          createdAt: now,
          updatedAt: now
        })
        .execute()
    }
    if (idempotency) {
      await createCompletedIdempotencyKey(trx, {
        ...idempotency,
        statusId: stored.statusId
      })
    }
    return stored.statusId
  })

export const getBlueskyReplyWrite = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<BlueskyReplyWrite | null> => {
  const row = await db
    .selectFrom('bluesky_reply_writes')
    .selectAll()
    .where('statusId', '=', statusId)
    .executeTakeFirst()
  return row ? toBlueskyReplyWrite(row) : null
}

export const beginBlueskyReplyWriteAttempt = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<string | null> => {
  const now = new Date()
  const attemptId = crypto.randomUUID()
  const result = await db
    .updateTable('bluesky_reply_writes')
    .set({ state: 'posting', attemptId, updatedAt: now })
    .where('statusId', '=', statusId)
    .where((eb) =>
      eb.or([
        eb('state', '=', 'pending'),
        eb.and([
          eb('state', '=', 'posting'),
          eb(
            'updatedAt',
            '<',
            timestampValue(now.getTime() - STALE_BLUESKY_REPLY_ATTEMPT_MS)
          )
        ])
      ])
    )
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0 ? attemptId : null
}

export const releaseBlueskyReplyWriteAttempt = async (
  db: Db,
  { statusId, attemptId }: { statusId: string; attemptId: string }
): Promise<boolean> => {
  const result = await db
    .updateTable('bluesky_reply_writes')
    .set({ state: 'pending', attemptId: null, updatedAt: new Date() })
    .where('statusId', '=', statusId)
    .where('state', '=', 'posting')
    .where('attemptId', '=', attemptId)
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0
}

export const markBlueskyReplyWritePosted = async (
  db: Db,
  {
    statusId,
    attemptId,
    cid,
    imageCount
  }: {
    statusId: string
    attemptId: string
    cid: string
    imageCount?: number
  }
): Promise<boolean> => {
  const posted = await inTransaction(db, async (trx) => {
    const result = await trx
      .updateTable('bluesky_reply_writes')
      .set({
        state: 'posted',
        attemptId: null,
        cid,
        error: null,
        updatedAt: new Date()
      })
      .where('statusId', '=', statusId)
      .where('state', '=', 'posting')
      .where('attemptId', '=', attemptId)
      .executeTakeFirst()
    if (Number(result.numUpdatedRows ?? 0) === 0) return false
    // The stored copy is this record: likes, reposts and replies need its cid.
    await trx
      .updateTable('bluesky_records')
      .set({ cid })
      .where('statusId', '=', statusId)
      .where('cid', '=', '')
      .execute()
    // Bluesky's copy took only the first images: the reply here shows those.
    if (imageCount !== undefined) {
      const attachments = await trx
        .selectFrom('attachments')
        .select('id')
        .where('statusId', '=', statusId)
        .orderBy('createdAt')
        .orderBy('id')
        .execute()
      const removed = attachments.slice(imageCount).map(({ id }) => id)
      if (removed.length > 0) {
        await trx.deleteFrom('attachments').where('id', 'in', removed).execute()
      }
    }
    // On Bluesky it is public: so it is here now, like any Bluesky post.
    await trx
      .deleteFrom('recipients')
      .where('statusId', '=', statusId)
      .execute()
    await insertStatusRecipients(trx, {
      statusId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      currentTime: new Date()
    })
    // Stored addressed to its author only, it did not date the account's
    // last post; public now, it does (set-if-newer, as a status create does).
    const status = await trx
      .selectFrom('statuses')
      .select(['actorId', 'createdAt'])
      .where('id', '=', statusId)
      .executeTakeFirst()
    if (status && status.createdAt !== null) {
      const createdAt = new Date(status.createdAt)
      await trx
        .updateTable('actors')
        .set({ lastStatusAt: createdAt })
        .where('id', '=', status.actorId)
        .where((eb) =>
          eb.or([
            eb('lastStatusAt', 'is', null),
            eb('lastStatusAt', '<', timestampValue(createdAt))
          ])
        )
        .execute()
    }
    return true
  })
  // After the commit, never inside it: on PostgreSQL a failed search write
  // would abort the transaction and silently roll back the change above.
  if (posted) await indexStatusSearchDocumentsByIds(db, [statusId])
  return posted
}

/**
 * Marks the write failed and removes its stored reply, in one transaction.
 * Only the attempt that holds the row; false when it no longer does.
 */
export const failBlueskyReplyWrite = async (
  db: Db,
  {
    statusId,
    error,
    attemptId
  }: { statusId: string; error: string; attemptId: string }
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const result = await trx
      .updateTable('bluesky_reply_writes')
      .set({ state: 'failed', attemptId: null, error, updatedAt: new Date() })
      .where('statusId', '=', statusId)
      .where('state', '=', 'posting')
      .where('attemptId', '=', attemptId)
      .executeTakeFirst()
    if (Number(result.numUpdatedRows ?? 0) === 0) return false
    await deleteStatusesWithoutReplies(trx, { statusIds: [statusId] })
    return true
  })

/** Rows still `pending` or `posting` that have not changed since `updatedBefore`. */
export const getStaleBlueskyReplyWrites = async (
  db: Db,
  { updatedBefore, limit = 100 }: { updatedBefore: number; limit?: number }
): Promise<BlueskyReplyWrite[]> => {
  const rows = await db
    .selectFrom('bluesky_reply_writes')
    .selectAll()
    .where('state', 'in', ['pending', 'posting'])
    .where('updatedAt', '<', timestampValue(updatedBefore))
    .orderBy('updatedAt', 'asc')
    .limit(limit)
    .execute()
  return rows.map(toBlueskyReplyWrite)
}

/** Bumps `updatedAt` on a still-pending row, after its job was queued again. */
export const touchBlueskyReplyWrite = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<void> => {
  await db
    .updateTable('bluesky_reply_writes')
    .set({ updatedAt: new Date() })
    .where('statusId', '=', statusId)
    .where('state', '=', 'pending')
    .execute()
}

export const deleteBlueskyReplyWrite = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<void> => {
  await db
    .deleteFrom('bluesky_reply_writes')
    .where('statusId', '=', statusId)
    .execute()
}

/** Deletes finished (`posted` or `failed`) rows last changed before `olderThan`. */
export const pruneBlueskyReplyWrites = async (
  db: Db,
  { olderThan }: { olderThan: number }
): Promise<number> => {
  const result = await db
    .deleteFrom('bluesky_reply_writes')
    .where('state', 'in', ['posted', 'failed'])
    .where('updatedAt', '<', timestampValue(olderThan))
    .executeTakeFirst()
  return Number(result.numDeletedRows ?? 0)
}

export const blueskyReplyWriteQueries = {
  createPendingBlueskyReply,
  getBlueskyReplyWrite,
  beginBlueskyReplyWriteAttempt,
  releaseBlueskyReplyWriteAttempt,
  markBlueskyReplyWritePosted,
  failBlueskyReplyWrite,
  getStaleBlueskyReplyWrites,
  touchBlueskyReplyWrite,
  deleteBlueskyReplyWrite,
  pruneBlueskyReplyWrites
}
