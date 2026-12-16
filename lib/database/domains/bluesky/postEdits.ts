// The one edit Bluesky takes of a post (lib/services/bluesky/postEdit.ts).
// The row is keyed by the post's at-uri, so inserting it claims the edit and a
// later edit of the same post finds it taken. It is kept once finished, until
// its status or its author's profile is deleted: it is the record that the
// post was edited, and a `not_shown` row holds the reason its author's
// notification shows.
import type { Selectable } from 'kysely'

import type {
  BlueskyPostEdit,
  BlueskyPostEditState
} from '@/lib/database/domains/bluesky/types'
import { type Db, inTransaction } from '@/lib/database/kysely'
import type { BlueskyPostEdits } from '@/lib/database/kysely/db'
import { timestampValue } from '@/lib/database/kysely/dialect'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'

const toBlueskyPostEdit = (
  row: Selectable<BlueskyPostEdits>
): BlueskyPostEdit => ({
  uri: row.uri,
  statusId: row.statusId,
  actorId: row.actorId,
  did: row.did,
  baseCid: row.baseCid,
  newCid: row.newCid ?? null,
  recordHash: row.recordHash ?? null,
  snapshot: row.snapshot ?? null,
  state: row.state as BlueskyPostEditState,
  error: row.error ?? null,
  createdAt: getCompatibleTime(row.createdAt),
  updatedAt: getCompatibleTime(row.updatedAt)
})

export const claimBlueskyPostEdit = async (
  db: Db,
  params: {
    uri: string
    statusId: string
    actorId: string
    did: string
    baseCid: string
    snapshot?: string
    skippedReason?: string
  }
): Promise<boolean> => {
  const { skippedReason, ...row } = params
  const now = new Date()
  const result = await db
    .insertInto('bluesky_post_edits')
    .values({
      ...row,
      state: skippedReason ? 'skipped' : 'pending',
      error: skippedReason ?? null,
      createdAt: now,
      updatedAt: now
    })
    .onConflict((oc) => oc.column('uri').doNothing())
    .executeTakeFirst()
  return Number(result.numInsertedOrUpdatedRows ?? 0) > 0
}

export const getBlueskyPostEdit = async (
  db: Db,
  { uri }: { uri: string }
): Promise<BlueskyPostEdit | null> => {
  const row = await db
    .selectFrom('bluesky_post_edits')
    .selectAll()
    .where('uri', '=', uri)
    .executeTakeFirst()
  return row ? toBlueskyPostEdit(row) : null
}

export const setBlueskyPostEditRecordHash = async (
  db: Db,
  { uri, recordHash }: { uri: string; recordHash: string }
): Promise<void> => {
  await db
    .updateTable('bluesky_post_edits')
    .set({ recordHash, updatedAt: new Date() })
    .where('uri', '=', uri)
    .where('state', '=', 'pending')
    .execute()
}

export const markBlueskyPostEditSent = async (
  db: Db,
  { uri, newCid }: { uri: string; newCid: string }
): Promise<boolean> => {
  const result = await db
    .updateTable('bluesky_post_edits')
    .set({ state: 'sent', newCid, updatedAt: new Date() })
    .where('uri', '=', uri)
    .where('state', '=', 'pending')
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0
}

export const markBlueskyPostEditShown = async (
  db: Db,
  { uri }: { uri: string }
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const edit = await trx
      .selectFrom('bluesky_post_edits')
      .select(['statusId', 'newCid'])
      .where('uri', '=', uri)
      .where('state', '=', 'sent')
      .executeTakeFirst()
    if (!edit?.newCid) return false
    const result = await trx
      .updateTable('bluesky_post_edits')
      .set({ state: 'shown', error: null, updatedAt: new Date() })
      .where('uri', '=', uri)
      .where('state', '=', 'sent')
      .executeTakeFirst()
    if (Number(result.numUpdatedRows ?? 0) === 0) return false
    // A reply to the copy, a like or a repost now names this version.
    await trx
      .updateTable('bluesky_crossposts')
      .set({ cid: edit.newCid, updatedAt: new Date() })
      .where('statusId', '=', edit.statusId)
      .where('uri', '=', uri)
      .execute()
    return true
  })

export const markBlueskyPostEditNotShown = async (
  db: Db,
  { uri, error }: { uri: string; error: string }
): Promise<boolean> => {
  const result = await db
    .updateTable('bluesky_post_edits')
    .set({ state: 'not_shown', error, updatedAt: new Date() })
    .where('uri', '=', uri)
    .where('state', 'in', ['pending', 'sent'])
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0
}

export const deleteUnsentBlueskyPostEdit = async (
  db: Db,
  { uri }: { uri: string }
): Promise<boolean> => {
  const result = await db
    .deleteFrom('bluesky_post_edits')
    .where('uri', '=', uri)
    .where('state', '=', 'pending')
    .executeTakeFirst()
  return Number(result.numDeletedRows ?? 0) > 0
}

export const getStaleBlueskyPostEdits = async (
  db: Db,
  { updatedBefore, limit = 100 }: { updatedBefore: number; limit?: number }
): Promise<BlueskyPostEdit[]> => {
  const rows = await db
    .selectFrom('bluesky_post_edits')
    .selectAll()
    .where('state', 'in', ['pending', 'sent'])
    .where('updatedAt', '<', timestampValue(updatedBefore))
    .orderBy('updatedAt', 'asc')
    .limit(limit)
    .execute()
  return rows.map(toBlueskyPostEdit)
}

export const blueskyPostEditQueries = {
  claimBlueskyPostEdit,
  getBlueskyPostEdit,
  setBlueskyPostEditRecordHash,
  markBlueskyPostEditSent,
  markBlueskyPostEditShown,
  markBlueskyPostEditNotShown,
  deleteUnsentBlueskyPostEdit,
  getStaleBlueskyPostEdits
}
