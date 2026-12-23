import { type ExpressionBuilder, type Selectable, sql } from 'kysely'
import { createHash } from 'node:crypto'

import type {
  CommitPdsSpaceWriteParams,
  CommitPdsSpaceWriteResult,
  ConfigurePdsSpaceParams,
  ConfigurePdsSpaceResult,
  CreatePdsSpaceParams,
  CreatePdsSpaceResult,
  ListPdsSpaceRecordOpsParams,
  ListPdsSpaceRecordsParams,
  ListPdsSpacesParams,
  MayAccessPdsSpace,
  NextPdsSpaceRev,
  PdsBlob,
  PdsListedSpace,
  PdsSpace,
  PdsSpaceCommit,
  PdsSpaceCopyCap,
  PdsSpaceMember,
  PdsSpaceNotices,
  PdsSpaceNotifyEndpoint,
  PdsSpaceNotifyRegistration,
  PdsSpaceRecord,
  PdsSpaceRecordOp,
  PdsSpaceUpdate,
  PdsSpaceWriter,
  RecordPdsSpaceWriterParams,
  RecordPdsSpaceWriterResult
} from '@/lib/database/domains/pds/types'
import { type DB, type Db, inTransaction } from '@/lib/database/kysely'
import type {
  PdsBlobs,
  PdsSpaceRecordOplog,
  PdsSpaceWriters,
  PdsSpaces
} from '@/lib/database/kysely/db'
import { forUpdate, timestampValue } from '@/lib/database/kysely/dialect'
import {
  chunkArray,
  getInsertBatchSize,
  getWhereInBatchSize
} from '@/lib/database/kysely/inList'
import { PDS_SPACE_NOTICE_WINDOW_MS } from '@/lib/services/pds/constants'

// atproto permissioned spaces. This file, `lib/services/pds/spaces/`, the
// generated types and the migrations are the only code that names a space
// table (`spaceTableReaders.test.ts`): space data is private, so no public
// reader (sync, repo reads, the firehose, backlinks, native copies) may reach
// it. `queries.ts` uses the helpers at the bottom for the blob reference split
// and the account deletions.
//
// Nothing here imports `@atproto/*`: the set hash, revs and CIDs are computed
// by `lib/services/pds/spaces/` and handed in.

const MAX_LIST_LIMIT = 1000

const clampLimit = (limit: number | undefined, fallback: number): number => {
  if (limit === undefined || !Number.isFinite(limit) || limit < 1) {
    return fallback
  }
  return Math.min(Math.floor(limit), MAX_LIST_LIMIT)
}

const toDate = (value: Date | number | undefined): Date => {
  if (value === undefined) return new Date()
  return value instanceof Date ? value : new Date(value)
}

const toBuffer = (data: Uint8Array): Buffer =>
  Buffer.isBuffer(data)
    ? data
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength)

/** STAR orders a space repo by the bytes of this string. */
const recordPath = (collection: string, rkey: string) => `${collection}/${rkey}`

// No NSID or rkey contains '/', so every path in `collection` lies strictly
// between `{collection}/` and `{collection}0` ('0' is the byte after '/'), and
// no other path does: the primary key serves the filter as a range.
const collectionRange = (collection: string) => ({
  gt: `${collection}/`,
  lt: `${collection}0`
})

const toSpace = (row: Selectable<PdsSpaces>): PdsSpace => ({
  id: Number(row.id),
  did: row.did,
  uri: row.uri,
  authorityDid: row.authorityDid,
  spaceType: row.spaceType,
  skey: row.skey,
  policy: row.policy ?? null,
  setHash: row.setHash ? toBuffer(row.setHash) : null,
  rev: row.rev ?? null,
  createdAt: Number(row.createdAt),
  deletedAt: row.deletedAt === null ? null : Number(row.deletedAt)
})

const toOp = (row: Selectable<PdsSpaceRecordOplog>): PdsSpaceRecordOp => ({
  spaceId: Number(row.spaceId),
  rev: row.rev,
  idx: Number(row.idx),
  collection: row.collection,
  rkey: row.rkey,
  cid: row.cid ?? null,
  prev: row.prev ?? null,
  createdAt: Number(row.createdAt)
})

const toWriter = (row: Selectable<PdsSpaceWriters>): PdsSpaceWriter => ({
  writerDid: row.writerDid,
  repoRev: row.repoRev,
  data: toBuffer(row.data),
  spaceRev: row.spaceRev,
  removedAt: row.removedAt === null ? null : Number(row.removedAt)
})

const toBlob = (row: Selectable<PdsBlobs>): PdsBlob => ({
  did: row.did,
  cid: row.cid,
  mimeType: row.mimeType,
  size: Number(row.size),
  storageKey: row.storageKey,
  createdAt: Number(row.createdAt)
})

export const createPdsSpace = async (
  db: Db,
  {
    did,
    uri,
    authorityDid,
    spaceType,
    skey,
    policy = null,
    createdAt,
    commit
  }: CreatePdsSpaceParams
): Promise<CreatePdsSpaceResult> =>
  inTransaction(db, async (trx) => {
    const created = async (row: Selectable<PdsSpaces>) => {
      const space = toSpace(row)
      if (commit) await applyCommit(trx, { did, spaceId: space.id, commit })
      return { created: true as const, space }
    }
    const existing = await forUpdate(
      trx,
      trx
        .selectFrom('pds_spaces')
        .selectAll()
        .where('did', '=', did)
        .where('uri', '=', uri)
    ).executeTakeFirst()
    if (existing && existing.deletedAt === null) {
      return { created: false, space: toSpace(existing) }
    }
    if (existing) {
      // A deleted space comes back empty, as the reference PDS's does. It keeps
      // its id, so the old space's syncers go too, with the deletion notice
      // still owed to them: they must not hear about the new one.
      await deleteSpaceContent(trx, Number(existing.id))
      await trx
        .deleteFrom('pds_space_notify_registrations')
        .where('spaceId', '=', existing.id)
        .execute()
      const revived = await trx
        .updateTable('pds_spaces')
        .set({ deletedAt: null, policy, setHash: null, rev: null })
        .where('id', '=', existing.id)
        .returningAll()
        .executeTakeFirstOrThrow()
      return created(revived)
    }
    const inserted = await trx
      .insertInto('pds_spaces')
      .values({
        did,
        uri,
        authorityDid,
        spaceType,
        skey,
        policy,
        setHash: null,
        rev: null,
        createdAt: toDate(createdAt),
        deletedAt: null
      })
      .onConflict((oc) => oc.columns(['did', 'uri']).doNothing())
      .returningAll()
      .executeTakeFirst()
    if (inserted) return created(inserted)
    // Another call created it between the read and the insert.
    const raced = await trx
      .selectFrom('pds_spaces')
      .selectAll()
      .where('did', '=', did)
      .where('uri', '=', uri)
      .executeTakeFirstOrThrow()
    return { created: false, space: toSpace(raced) }
  })

export const getPdsSpace = async (
  db: Db,
  { did, uri }: { did: string; uri: string }
): Promise<PdsSpace | null> => {
  const row = await db
    .selectFrom('pds_spaces')
    .selectAll()
    .where('did', '=', did)
    .where('uri', '=', uri)
    .executeTakeFirst()
  return row ? toSpace(row) : null
}

export const getPdsSpaceById = async (
  db: Db,
  { spaceId }: { spaceId: number }
): Promise<PdsSpace | null> => {
  const row = await db
    .selectFrom('pds_spaces')
    .selectAll()
    .where('id', '=', spaceId)
    .executeTakeFirst()
  return row ? toSpace(row) : null
}

export const listPdsSpaces = async (
  db: Db,
  { did, spaceType, authorityDid, cursor, limit }: ListPdsSpacesParams
): Promise<{ spaces: PdsListedSpace[]; cursor?: string }> => {
  const pageSize = clampLimit(limit, 50)
  let query = db
    .selectFrom('pds_spaces')
    .selectAll()
    .select((eb) =>
      eb
        .selectFrom('pds_space_writers')
        .select(({ fn }) => fn.max('pds_space_writers.spaceRev').as('rev'))
        .whereRef('pds_space_writers.spaceId', '=', 'pds_spaces.id')
        .as('spaceRev')
    )
    .where('did', '=', did)
    .where('deletedAt', 'is', null)
  if (spaceType !== undefined) {
    query = query.where('spaceType', '=', spaceType)
  }
  if (authorityDid !== undefined) {
    query = query.where('authorityDid', '=', authorityDid)
  }
  if (cursor !== undefined) {
    query = query.where('uri', '>', cursor)
  }
  const rows = await query
    .orderBy('uri', 'asc')
    .limit(pageSize + 1)
    .execute()
  const hasMore = rows.length > pageSize
  const page = hasMore ? rows.slice(0, pageSize) : rows
  return {
    spaces: page.map((row) => ({
      ...toSpace(row),
      spaceRev: row.spaceRev ?? null
    })),
    cursor: hasMore ? page[page.length - 1]?.uri : undefined
  }
}

// A commit that is part of a larger change: the change goes when it cannot.
const applyCommit = async (
  trx: Db,
  {
    did,
    spaceId,
    commit
  }: { did: string; spaceId: number; commit: PdsSpaceCommit }
): Promise<PdsSpaceUpdate | null> => {
  const result = await commitPdsSpaceWrite(trx, {
    did,
    space: { id: spaceId },
    ...commit
  })
  if (!result.committed) {
    throw new Error('Space repo changed during a locked write')
  }
  return result.update
}

const toMember = (row: {
  memberDid: string
  canRead: boolean | number
  canWrite: boolean | number
}): PdsSpaceMember => ({
  memberDid: row.memberDid,
  canRead: Boolean(row.canRead),
  canWrite: Boolean(row.canWrite)
})

export const getPdsSpaceMember = async (
  db: Db,
  { spaceId, memberDid }: { spaceId: number; memberDid: string }
): Promise<PdsSpaceMember | null> => {
  const row = await db
    .selectFrom('pds_space_members')
    .select(['memberDid', 'canRead', 'canWrite'])
    .where('spaceId', '=', spaceId)
    .where('memberDid', '=', memberDid)
    .executeTakeFirst()
  return row ? toMember(row) : null
}

/** Members after `cursor`, in the order of their DIDs' bytes. */
export const listPdsSpaceMembers = async (
  db: Db,
  {
    spaceId,
    cursor,
    limit
  }: { spaceId: number; cursor?: string; limit?: number }
): Promise<PdsSpaceMember[]> => {
  const rows = await db
    .selectFrom('pds_space_members')
    .select(['memberDid', 'canRead', 'canWrite'])
    .where('spaceId', '=', spaceId)
    .$if(cursor !== undefined, (qb) =>
      qb.where('memberDid', '>', cursor as string)
    )
    .orderBy('memberDid', 'asc')
    .limit(clampLimit(limit, 100))
    .execute()
  return rows.map(toMember)
}

export const countPdsSpaceMembers = async (
  db: Db,
  { spaceId }: { spaceId: number }
): Promise<number> => {
  const row = await db
    .selectFrom('pds_space_members')
    .select(({ fn }) => fn.countAll().as('count'))
    .where('spaceId', '=', spaceId)
    .executeTakeFirstOrThrow()
  return Number(row.count)
}

/**
 * Changes an own space's policy and member list, takes those who lose write
 * access out of its writers, and applies the commit that publishes the change,
 * in one transaction that holds the space's row: a write, a credential or a
 * registration is decided by the space before the change or after it.
 */
export const configurePdsSpace = async (
  db: Db,
  {
    did,
    spaceId,
    policy,
    clearMembers = false,
    putMembers = [],
    removeMembers = [],
    nextSpaceRev,
    commit
  }: ConfigurePdsSpaceParams
): Promise<ConfigurePdsSpaceResult> =>
  inTransaction(db, async (trx) => {
    if (!(await lockLiveSpace(trx, spaceId))) return { configured: false }
    if (policy !== undefined) {
      await trx
        .updateTable('pds_spaces')
        .set({ policy })
        .where('id', '=', spaceId)
        .execute()
    }
    if (clearMembers) {
      await trx
        .deleteFrom('pds_space_members')
        .where('spaceId', '=', spaceId)
        .execute()
    }
    const losesWrite: string[] = []
    for (const { memberDid, canRead, canWrite } of putMembers) {
      await trx
        .insertInto('pds_space_members')
        .values({
          spaceId,
          memberDid,
          canRead,
          canWrite,
          createdAt: new Date()
        })
        .onConflict((oc) =>
          oc.columns(['spaceId', 'memberDid']).doUpdateSet({
            canRead,
            canWrite
          })
        )
        .execute()
      if (!canWrite) losesWrite.push(memberDid)
    }
    for (const memberDid of removeMembers) {
      const removed = await trx
        .deleteFrom('pds_space_members')
        .where('spaceId', '=', spaceId)
        .where('memberDid', '=', memberDid)
        .executeTakeFirst()
      // One that was not a member keeps its place among the writers.
      if (Number(removed.numDeletedRows) > 0) losesWrite.push(memberDid)
    }
    const updates: PdsSpaceUpdate[] = []
    for (const writerDid of losesWrite) {
      const update = await removePdsSpaceWriter(trx, {
        spaceId,
        writerDid,
        nextSpaceRev
      })
      if (update) updates.push(update)
    }
    const published = commit
      ? await applyCommit(trx, { did, spaceId, commit })
      : null
    return {
      configured: true,
      updates: published ? [...updates, published] : updates
    }
  })

export const deletePdsSpace = async (
  db: Db,
  {
    did,
    uri,
    deletedAt
  }: { did: string; uri: string; deletedAt?: Date | number }
): Promise<{
  deleted: boolean
  blobStorageKeys: string[]
  notices: PdsSpaceNotices | null
}> =>
  inTransaction(db, async (trx) => {
    // Locked before anything goes, so a writer or registration that got in
    // first is seen by the deletes below, and a later one finds a tombstone.
    const space = await forUpdate(
      trx,
      trx
        .selectFrom('pds_spaces')
        .select('id')
        .where('did', '=', did)
        .where('uri', '=', uri)
        .where('deletedAt', 'is', null)
    ).executeTakeFirst()
    if (!space) return { deleted: false, blobStorageKeys: [], notices: null }
    const spaceId = Number(space.id)
    const at = toDate(deletedAt)
    const noticeUntil = at.getTime() + PDS_SPACE_NOTICE_WINDOW_MS
    const candidates = await deleteSpaceContent(trx, spaceId)
    await trx
      .deleteFrom('pds_space_members')
      .where('spaceId', '=', space.id)
      .execute()
    await trx
      .deleteFrom('pds_space_writers')
      .where('spaceId', '=', space.id)
      .execute()
    // Every registered syncer, a lapsed one included, is owed one notice that
    // the space is gone. It replaces an expiry notice still pending.
    const owed = await trx
      .updateTable('pds_space_notify_registrations')
      .set({
        pendingNotice: 'spaceDeleted',
        noticeAttempts: 0,
        noticeUntil: new Date(noticeUntil)
      })
      .where('spaceId', '=', space.id)
      .executeTakeFirst()
    await trx
      .updateTable('pds_spaces')
      .set({
        deletedAt: at,
        policy: null,
        setHash: null,
        rev: null
      })
      .where('id', '=', space.id)
      .execute()
    const blobStorageKeys = await deleteUnreferencedPdsBlobs(trx, {
      did,
      cids: candidates
    })
    return {
      deleted: true,
      blobStorageKeys,
      notices: Number(owed.numUpdatedRows) > 0 ? { spaceId, noticeUntil } : null
    }
  })

export const getPdsSpaceRecord = async (
  db: Db,
  {
    spaceId,
    collection,
    rkey
  }: { spaceId: number; collection: string; rkey: string }
): Promise<PdsSpaceRecord | null> => {
  const row = await db
    .selectFrom('pds_space_records')
    .select([
      'spaceId',
      'did',
      'collection',
      'rkey',
      'cid',
      'value',
      'repoRev',
      'indexedAt'
    ])
    .where('spaceId', '=', spaceId)
    .where('path', '=', recordPath(collection, rkey))
    .executeTakeFirst()
  if (!row) return null
  return {
    spaceId: Number(row.spaceId),
    did: row.did,
    collection: row.collection,
    rkey: row.rkey,
    cid: row.cid,
    value: toBuffer(row.value),
    repoRev: row.repoRev,
    indexedAt: Number(row.indexedAt)
  }
}

export const listPdsSpaceRecords = async (
  db: Db,
  {
    spaceId,
    collection,
    cursor,
    limit,
    excludeValues = false,
    reverse = false
  }: ListPdsSpaceRecordsParams
): Promise<{ records: PdsSpaceRecord[]; cursor?: string }> => {
  const pageSize = clampLimit(limit, 50)
  // A cursor replaces the range's bound on its side rather than adding a
  // second one.
  const range = collection === undefined ? {} : collectionRange(collection)
  let { gt: lower, lt: upper } = range as { gt?: string; lt?: string }
  if (
    cursor !== undefined &&
    !reverse &&
    (lower === undefined || cursor > lower)
  ) {
    lower = cursor
  }
  if (
    cursor !== undefined &&
    reverse &&
    (upper === undefined || cursor < upper)
  ) {
    upper = cursor
  }
  const rows = await db
    .selectFrom('pds_space_records')
    .select([
      'spaceId',
      'did',
      'path',
      'collection',
      'rkey',
      'cid',
      'repoRev',
      'indexedAt'
    ])
    .where('spaceId', '=', spaceId)
    .$if(lower !== undefined, (qb) => qb.where('path', '>', lower as string))
    .$if(upper !== undefined, (qb) => qb.where('path', '<', upper as string))
    .$if(!excludeValues, (qb) => qb.select('value'))
    .orderBy('path', reverse ? 'desc' : 'asc')
    .limit(pageSize + 1)
    .execute()
  const hasMore = rows.length > pageSize
  const page = hasMore ? rows.slice(0, pageSize) : rows
  return {
    records: page.map((row) => ({
      spaceId: Number(row.spaceId),
      did: row.did,
      collection: row.collection,
      rkey: row.rkey,
      cid: row.cid,
      ...(row.value ? { value: toBuffer(row.value) } : {}),
      repoRev: row.repoRev,
      indexedAt: Number(row.indexedAt)
    })),
    cursor: hasMore ? page[page.length - 1]?.path : undefined
  }
}

/** The distinct collections of a space's records. */
export const listPdsSpaceCollections = async (
  db: Db,
  { spaceId }: { spaceId: number }
): Promise<string[]> => {
  const rows = await db
    .selectFrom('pds_space_records')
    .select('collection')
    .distinct()
    .where('spaceId', '=', spaceId)
    .orderBy('collection', 'asc')
    .execute()
  return rows.map((row) => row.collection)
}

const holdsPdsSpaceRecord = async (db: Db, spaceId: number): Promise<boolean> =>
  Boolean(
    await db
      .selectFrom('pds_space_records')
      .select('spaceId')
      .where('spaceId', '=', spaceId)
      .limit(1)
      .executeTakeFirst()
  )

// Whether one more copy may hold records. Only copies that hold one count, so
// emptying a copy frees its place. The caller holds the account's repo lock, so
// no other copy of the account is being filled.
const hasRoomForSpaceCopy = async (
  trx: Db,
  did: string,
  { authorityDid, maxSpaces, maxSpacesPerAuthority }: PdsSpaceCopyCap
): Promise<boolean> => {
  const { held, heldOfAuthority } = await trx
    .selectFrom('pds_spaces')
    .select(({ fn }) => [
      fn.countAll().as('held'),
      fn
        .countAll()
        .filterWhere('authorityDid', '=', authorityDid)
        .as('heldOfAuthority')
    ])
    .where('did', '=', did)
    .where('authorityDid', '!=', did)
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom('pds_space_records')
          .select('pds_space_records.spaceId')
          .whereRef('pds_space_records.spaceId', '=', 'pds_spaces.id')
      )
    )
    .executeTakeFirstOrThrow()
  return (
    Number(held) < maxSpaces && Number(heldOfAuthority) < maxSpacesPerAuthority
  )
}

/**
 * Applies one space commit in one transaction: the caller holds the repo lock,
 * read each op's `prev` and computed `setHash` and `rev` from the stored
 * state, so this is a compare-and-set on the space's `rev`. Blobs no public or
 * space record names any more are deleted, and their files returned. The first
 * commit into another authority's space creates the account's copy of it;
 * `copyCap` is checked when a copy gets its first record, one emptied before
 * included. With `writer` (a space whose authority is hosted here) the
 * account's writer row in the authority's space moves to this commit too,
 * unless that space is gone or its policy refuses the account: the account's
 * own records are its own to write, so the commit stands either way.
 */
export const commitPdsSpaceWrite = async (
  db: Db,
  {
    did,
    space,
    copyCap,
    expectedRev,
    rev,
    setHash,
    ops,
    clear,
    writer,
    now
  }: CommitPdsSpaceWriteParams
): Promise<CommitPdsSpaceWriteResult> => {
  for (const op of ops) {
    if (op.cid !== null && op.value === undefined) {
      throw new Error('A space record write needs its value')
    }
  }
  return inTransaction(db, async (trx) => {
    const at = toDate(now)
    if (
      copyCap &&
      ops.some((op) => op.cid !== null) &&
      !('id' in space && (await holdsPdsSpaceRecord(trx, space.id))) &&
      !(await hasRoomForSpaceCopy(trx, did, copyCap))
    ) {
      return { committed: false, reason: 'tooManySpaces' }
    }
    const spaceId =
      'id' in space
        ? space.id
        : (await createPdsSpace(trx, { did, ...space })).space.id
    const updated = await trx
      .updateTable('pds_spaces')
      .set({ setHash: toBuffer(setHash), rev })
      .where('id', '=', spaceId)
      .where('did', '=', did)
      .where('deletedAt', 'is', null)
      .where('rev', expectedRev === null ? 'is' : '=', expectedRev)
      .returning(['uri', 'authorityDid'])
      .executeTakeFirst()
    if (!updated) return { committed: false, reason: 'conflict' }
    // The update above holds the account's own copy. No commit waits for
    // another account's copy, so two of them never wait for each other.
    const recorded = writer
      ? await recordPdsSpaceWriter(trx, {
          authorityDid: updated.authorityDid,
          uri: updated.uri,
          writerDid: did,
          repoRev: rev,
          ...writer
        })
      : null

    const candidates = new Set<string>(
      clear ? await deleteSpaceContent(trx, spaceId, clear.keep) : []
    )
    for (const op of ops) {
      const path = recordPath(op.collection, op.rkey)
      const previous = await trx
        .deleteFrom('pds_space_record_blobs')
        .where('spaceId', '=', spaceId)
        .where('path', '=', path)
        .returning('blobCid')
        .execute()
      for (const row of previous) candidates.add(row.blobCid)

      if (op.cid === null) {
        await trx
          .deleteFrom('pds_space_records')
          .where('spaceId', '=', spaceId)
          .where('path', '=', path)
          .execute()
        continue
      }
      const record = {
        did,
        collection: op.collection,
        rkey: op.rkey,
        cid: op.cid,
        value: toBuffer(op.value as Uint8Array),
        repoRev: rev,
        indexedAt: at
      }
      await trx
        .insertInto('pds_space_records')
        .values({ spaceId, path, ...record })
        .onConflict((oc) => oc.columns(['spaceId', 'path']).doUpdateSet(record))
        .execute()
      const blobCids = Array.from(new Set(op.blobCids ?? []))
      if (blobCids.length > 0) {
        const rows = blobCids.map((blobCid) => ({
          did,
          spaceId,
          path,
          blobCid
        }))
        for (const chunk of chunkArray(
          rows,
          getInsertBatchSize(trx, rows[0])
        )) {
          await trx.insertInto('pds_space_record_blobs').values(chunk).execute()
        }
      }
    }

    const oplog = ops.map((op, idx) => ({
      spaceId,
      rev,
      idx,
      collection: op.collection,
      rkey: op.rkey,
      cid: op.cid,
      prev: op.prev,
      createdAt: at
    }))
    if (oplog.length > 0) {
      for (const chunk of chunkArray(
        oplog,
        getInsertBatchSize(trx, oplog[0])
      )) {
        await trx.insertInto('pds_space_record_oplog').values(chunk).execute()
      }
    }

    const deletedBlobStorageKeys = await deleteUnreferencedPdsBlobs(trx, {
      did,
      cids: Array.from(candidates)
    })
    return {
      committed: true,
      spaceId,
      update: recorded?.status === 'recorded' ? recorded.update : null,
      isWriterUnanswered: recorded?.status === 'unanswered',
      deletedBlobStorageKeys
    }
  })
}

export const listPdsSpaceRecordOps = async (
  db: Db,
  {
    spaceId,
    since,
    after,
    limit,
    includeValues = false,
    untilRev
  }: ListPdsSpaceRecordOpsParams
): Promise<{
  ops: PdsSpaceRecordOp[]
  cursor?: { rev: string; idx: number }
}> => {
  const pageSize = clampLimit(limit, 100)
  let query = db
    .selectFrom('pds_space_record_oplog')
    // The record's value only while it still has the op's CID: a later op
    // superseded it otherwise, and its stale value is not served.
    .leftJoin('pds_space_records', (join) =>
      join
        .onRef(
          'pds_space_records.spaceId',
          '=',
          'pds_space_record_oplog.spaceId'
        )
        .on(
          'pds_space_records.path',
          '=',
          sql<string>`pds_space_record_oplog.collection || '/' || pds_space_record_oplog.rkey`
        )
        .onRef('pds_space_records.cid', '=', 'pds_space_record_oplog.cid')
    )
    .selectAll('pds_space_record_oplog')
    .$if(includeValues, (qb) => qb.select('pds_space_records.value'))
    .where('pds_space_record_oplog.spaceId', '=', spaceId)
  if (since !== undefined) {
    query = query.where('pds_space_record_oplog.rev', '>', since)
  }
  if (untilRev !== undefined) {
    query = query.where('pds_space_record_oplog.rev', '<=', untilRev)
  }
  if (after !== undefined) {
    query = query.where((eb) =>
      eb.or([
        eb('pds_space_record_oplog.rev', '>', after.rev),
        eb.and([
          eb('pds_space_record_oplog.rev', '=', after.rev),
          eb('pds_space_record_oplog.idx', '>', after.idx)
        ])
      ])
    )
  }
  const rows = await query
    .orderBy('pds_space_record_oplog.rev', 'asc')
    .orderBy('pds_space_record_oplog.idx', 'asc')
    .limit(pageSize + 1)
    .execute()
  const hasMore = rows.length > pageSize
  const page = (hasMore ? rows.slice(0, pageSize) : rows).map((row) => {
    const value = (row as { value?: Uint8Array | null }).value
    return { ...toOp(row), ...(value ? { value: toBuffer(value) } : {}) }
  })
  const last = page[page.length - 1]
  return {
    ops: page,
    cursor: hasMore && last ? { rev: last.rev, idx: last.idx } : undefined
  }
}

// Whatever moves a space's `spaceRev`, or adds a row that must not outlive the
// space, holds the space's row first: two writers then never take the same
// next `spaceRev`, and nothing lands in a space deleted meanwhile.
const lockLiveSpace = async (
  trx: Db,
  spaceId: number
): Promise<{ policy: string | null } | undefined> =>
  forUpdate(
    trx,
    trx
      .selectFrom('pds_spaces')
      .select('policy')
      .where('id', '=', spaceId)
      .where('deletedAt', 'is', null)
  ).executeTakeFirst()

/** The space's newest `spaceRev`, a removal's included; null before a write. */
export const getPdsSpaceRev = async (
  db: Db,
  { spaceId }: { spaceId: number }
): Promise<string | null> => {
  const row = await db
    .selectFrom('pds_space_writers')
    .select(({ fn }) => fn.max('spaceRev').as('spaceRev'))
    .where('spaceId', '=', spaceId)
    .executeTakeFirst()
  return row?.spaceRev ?? null
}

/**
 * Moves the account's writer row to its commit `repoRev` at the space's next
 * `spaceRev`; one that is not newer than the stored commit changes nothing
 * (null). A removed writer that writes again is a writer again, and a new one
 * as any other: `full` once `maxNewWriters` others write. The caller holds the space's row.
 */
const recordSpaceWriter = async (
  trx: Db,
  {
    spaceId,
    writerDid,
    repoRev,
    data,
    nextSpaceRev,
    maxNewWriters
  }: {
    spaceId: number
    writerDid: string
    repoRev: string
    data: Uint8Array
    nextSpaceRev: NextPdsSpaceRev
    maxNewWriters: number | null
  }
): Promise<PdsSpaceUpdate | null | 'full'> => {
  const stored = await trx
    .selectFrom('pds_space_writers')
    .select(['repoRev', 'removedAt'])
    .where('spaceId', '=', spaceId)
    .where('writerDid', '=', writerDid)
    .executeTakeFirst()
  if (stored && stored.repoRev >= repoRev) return null
  if ((!stored || stored.removedAt !== null) && maxNewWriters !== null) {
    const { count } = await trx
      .selectFrom('pds_space_writers')
      .select(({ fn }) => fn.countAll().as('count'))
      .where('spaceId', '=', spaceId)
      .where('removedAt', 'is', null)
      .executeTakeFirstOrThrow()
    if (Number(count) >= maxNewWriters) return 'full'
  }
  const prevSpaceRev = await getPdsSpaceRev(trx, { spaceId })
  const spaceRev = nextSpaceRev(prevSpaceRev)
  const row = { repoRev, data: toBuffer(data), spaceRev, removedAt: null }
  await trx
    .insertInto('pds_space_writers')
    .values({ spaceId, writerDid, ...row })
    .onConflict((oc) => oc.columns(['spaceId', 'writerDid']).doUpdateSet(row))
    .execute()
  return { spaceId, spaceRev, prevSpaceRev }
}

/**
 * Marks the account as no longer a writer, at the space's next `spaceRev`: the
 * row stays, so a listing reports the removal. Null when the space is gone or
 * the account is not one of its writers.
 */
export const removePdsSpaceWriter = async (
  db: Db,
  {
    spaceId,
    writerDid,
    nextSpaceRev
  }: { spaceId: number; writerDid: string; nextSpaceRev: NextPdsSpaceRev }
): Promise<PdsSpaceUpdate | null> =>
  inTransaction(db, async (trx) => {
    if (!(await lockLiveSpace(trx, spaceId))) return null
    const prevSpaceRev = await getPdsSpaceRev(trx, { spaceId })
    const spaceRev = nextSpaceRev(prevSpaceRev)
    const result = await trx
      .updateTable('pds_space_writers')
      .set({ spaceRev, removedAt: new Date() })
      .where('spaceId', '=', spaceId)
      .where('writerDid', '=', writerDid)
      .where('removedAt', 'is', null)
      .executeTakeFirst()
    return Number(result.numUpdatedRows) > 0
      ? { spaceId, spaceRev, prevSpaceRev }
      : null
  })

/**
 * Records the account's commit `repoRev` in the authority's own space, held
 * while its policy and member list are asked and its writers change, so neither
 * a change of either nor a delete gets in between. Under a policy that lets
 * anyone write, or leaves that to an app, one the list does not name is new only
 * while the space has fewer than `maxWriters`.
 */
export const recordPdsSpaceWriter = async (
  db: Db,
  {
    authorityDid,
    uri,
    mayWrite,
    maxWriters,
    ...commit
  }: RecordPdsSpaceWriterParams
): Promise<RecordPdsSpaceWriterResult> =>
  inTransaction(db, async (trx) => {
    const space = await forUpdate(
      trx,
      trx
        .selectFrom('pds_spaces')
        .select(['id', 'policy'])
        .where('did', '=', authorityDid)
        .where('uri', '=', uri)
        .where('deletedAt', 'is', null)
    ).executeTakeFirst()
    if (!space) return { status: 'notFound' }
    const spaceId = Number(space.id)
    const { writerDid } = commit
    const member = await getPdsSpaceMember(trx, {
      spaceId,
      memberDid: writerDid
    })
    const answer = mayWrite(space.policy ?? null, member)
    if (answer !== true) return { status: answer || 'forbidden' }
    const update = await recordSpaceWriter(trx, {
      spaceId,
      ...commit,
      maxNewWriters: member || writerDid === authorityDid ? null : maxWriters
    })
    return update === 'full'
      ? { status: 'full' }
      : { status: 'recorded', update }
  })

/** The space's writers after `cursor`, removed ones too, in `spaceRev` order. */
export const listPdsSpaceWriters = async (
  db: Db,
  {
    spaceId,
    cursor,
    limit
  }: { spaceId: number; cursor?: string; limit?: number }
): Promise<PdsSpaceWriter[]> => {
  const rows = await db
    .selectFrom('pds_space_writers')
    .selectAll()
    .where('spaceId', '=', spaceId)
    .$if(cursor !== undefined, (qb) =>
      qb.where('spaceRev', '>', cursor as string)
    )
    .orderBy('spaceRev', 'asc')
    .limit(clampLimit(limit, 100))
    .execute()
  return rows.map(toWriter)
}

/**
 * The writer whose latest change is the one at `spaceRev`, or null: a later
 * change moved its row to a `spaceRev` of its own.
 */
export const getPdsSpaceWriterAt = async (
  db: Db,
  { spaceId, spaceRev }: { spaceId: number; spaceRev: string }
): Promise<PdsSpaceWriter | null> => {
  const row = await db
    .selectFrom('pds_space_writers')
    .selectAll()
    .where('spaceId', '=', spaceId)
    .where('spaceRev', '=', spaceRev)
    .executeTakeFirst()
  return row ? toWriter(row) : null
}

// A URI holds no newline, so the pair has one spelling. The endpoint and token
// together are too long for an index.
const registrationKeyOf = ({ endpoint, token }: PdsSpaceNotifyEndpoint) =>
  createHash('sha256').update(`${endpoint}\n${token}`).digest('base64url')

/** Whether the endpoint and token are registered and have not lapsed. */
export const hasPdsSpaceNotifyRegistration = async (
  db: Db,
  { spaceId, ...registration }: { spaceId: number } & PdsSpaceNotifyEndpoint
): Promise<boolean> => {
  const row = await db
    .selectFrom('pds_space_notify_registrations')
    .select('id')
    .where('spaceId', '=', spaceId)
    .where('registrationKey', '=', registrationKeyOf(registration))
    .where('expiresAt', '>', timestampValue(new Date()))
    .executeTakeFirst()
  return row !== undefined
}

/** The space's registrations that have not lapsed, or those of `endpoint`. */
export const countPdsSpaceNotifyRegistrations = async (
  db: Db,
  { spaceId, endpoint }: { spaceId: number; endpoint?: string }
): Promise<number> => {
  const row = await db
    .selectFrom('pds_space_notify_registrations')
    .select(({ fn }) => fn.countAll().as('count'))
    .where('spaceId', '=', spaceId)
    .$if(endpoint !== undefined, (qb) =>
      qb.where('endpoint', '=', endpoint as string)
    )
    .where('expiresAt', '>', timestampValue(new Date()))
    .executeTakeFirstOrThrow()
  return Number(row.count)
}

/**
 * Registers the endpoint and token until `expiresAt`, or renews them: a renewed
 * registration is owed no notice of an earlier lapse. Nothing is stored when
 * the space is gone or no longer lets `reader` in, or when the registration is
 * not live and `maxRegistrations` others are, or `maxRegistrationsPerEndpoint`
 * at its address.
 */
export const putPdsSpaceNotifyRegistration = async (
  db: Db,
  {
    spaceId,
    endpoint,
    token,
    expiresAt,
    maxRegistrations,
    maxRegistrationsPerEndpoint = maxRegistrations,
    reader
  }: {
    spaceId: number
    expiresAt: Date | number
    maxRegistrations: number
    maxRegistrationsPerEndpoint?: number
    reader?: { did: string | undefined; mayRead: MayAccessPdsSpace }
  } & PdsSpaceNotifyEndpoint
): Promise<'registered' | 'notFound' | 'forbidden' | 'unanswered' | 'full'> =>
  inTransaction(db, async (trx) => {
    const space = await lockLiveSpace(trx, spaceId)
    if (!space) return 'notFound'
    if (reader) {
      const member =
        reader.did === undefined
          ? null
          : await getPdsSpaceMember(trx, { spaceId, memberDid: reader.did })
      const answer = reader.mayRead(space.policy, member)
      if (answer !== true) return answer || 'forbidden'
    }
    // The lock above keeps two calls from taking the same last place.
    if (
      !(await hasPdsSpaceNotifyRegistration(trx, {
        spaceId,
        endpoint,
        token
      })) &&
      ((await countPdsSpaceNotifyRegistrations(trx, { spaceId })) >=
        maxRegistrations ||
        (await countPdsSpaceNotifyRegistrations(trx, { spaceId, endpoint })) >=
          maxRegistrationsPerEndpoint)
    ) {
      return 'full'
    }
    const renewed = {
      expiresAt: toDate(expiresAt),
      expiryNotified: false,
      pendingNotice: null,
      noticeAttempts: 0,
      noticeUntil: null
    }
    await trx
      .insertInto('pds_space_notify_registrations')
      .values({
        spaceId,
        registrationKey: registrationKeyOf({ endpoint, token }),
        endpoint,
        token,
        ...renewed
      })
      .onConflict((oc) =>
        oc.columns(['spaceId', 'registrationKey']).doUpdateSet(renewed)
      )
      .execute()
    return 'registered'
  })

/** Withdraws a registration, unless a notice is still owed to it. */
export const deletePdsSpaceNotifyRegistration = async (
  db: Db,
  { spaceId, ...registration }: { spaceId: number } & PdsSpaceNotifyEndpoint
): Promise<void> => {
  await db
    .deleteFrom('pds_space_notify_registrations')
    .where('spaceId', '=', spaceId)
    .where('registrationKey', '=', registrationKeyOf(registration))
    .where('pendingNotice', 'is', null)
    .execute()
}

/**
 * Whether an update of the space has anyone to go to: a registration that has
 * not lapsed, or one that has and was not told so.
 */
export const hasPdsSpaceUpdateAudience = async (
  db: Db,
  { spaceId }: { spaceId: number }
): Promise<boolean> =>
  Boolean(
    await db
      .selectFrom('pds_space_notify_registrations')
      .select('id')
      .where('spaceId', '=', spaceId)
      .where('expiryNotified', '=', false)
      .limit(1)
      .executeTakeFirst()
  )

const toRegistration = (row: {
  id: number | string | bigint
  endpoint: string
  token: string
}): PdsSpaceNotifyRegistration => ({
  id: Number(row.id),
  endpoint: row.endpoint,
  token: row.token
})

/** The registrations that have not lapsed at `now`, at most `limit`. */
export const listPdsSpaceNotifyRegistrations = async (
  db: Db,
  {
    spaceId,
    now,
    limit
  }: { spaceId: number; now: Date | number; limit: number }
): Promise<PdsSpaceNotifyRegistration[]> => {
  const rows = await db
    .selectFrom('pds_space_notify_registrations')
    .select(['id', 'endpoint', 'token'])
    .where('spaceId', '=', spaceId)
    .where('expiresAt', '>', timestampValue(now))
    .orderBy('id', 'asc')
    .limit(limit)
    .execute()
  return rows.map(toRegistration)
}

/**
 * Marks each registration that lapsed by `now` as owed an expiry notice until
 * `noticeUntil`, once, and answers how many there were.
 */
export const claimLapsedPdsSpaceNotifyRegistrations = async (
  db: Db,
  { spaceId, noticeUntil, now }: PdsSpaceNotices & { now: Date | number }
): Promise<number> =>
  inTransaction(db, async (trx) => {
    if (!(await lockLiveSpace(trx, spaceId))) return 0
    const result = await trx
      .updateTable('pds_space_notify_registrations')
      .set({
        expiryNotified: true,
        pendingNotice: 'registrationExpired',
        noticeAttempts: 0,
        noticeUntil: new Date(noticeUntil)
      })
      .where('spaceId', '=', spaceId)
      .where('expiresAt', '<=', timestampValue(now))
      .where('expiryNotified', '=', false)
      .where('pendingNotice', 'is', null)
      .executeTakeFirst()
    return Number(result.numUpdatedRows)
  })

/** Registrations still owed one of the notices, tried at most `attempt` times. */
export const listPdsSpaceNotices = async (
  db: Db,
  {
    spaceId,
    noticeUntil,
    attempt,
    limit
  }: PdsSpaceNotices & { attempt: number; limit: number }
): Promise<PdsSpaceNotifyRegistration[]> => {
  const rows = await db
    .selectFrom('pds_space_notify_registrations')
    .select(['id', 'endpoint', 'token'])
    .where('spaceId', '=', spaceId)
    .where('pendingNotice', 'is not', null)
    .where('noticeUntil', '=', timestampValue(noticeUntil))
    .where('noticeAttempts', '<=', attempt)
    .orderBy('id', 'asc')
    .limit(limit)
    .execute()
  return rows.map(toRegistration)
}

/**
 * Notices no try has been recorded for, whose window ends between `after` and
 * `before`, one per space and window, in that order from past `cursor` on.
 */
export const listUntriedPdsSpaceNotices = async (
  db: Db,
  {
    after,
    before,
    cursor,
    limit
  }: {
    after: Date | number
    before: Date | number
    cursor?: PdsSpaceNotices
    limit: number
  }
): Promise<(PdsSpaceNotices & { authorityDid: string })[]> => {
  const rows = await db
    .selectFrom('pds_space_notify_registrations as registration')
    .innerJoin('pds_spaces as space', 'space.id', 'registration.spaceId')
    .select([
      'registration.spaceId',
      'registration.noticeUntil',
      'space.authorityDid'
    ])
    .distinct()
    .where('registration.pendingNotice', 'is not', null)
    .where('registration.noticeAttempts', '=', 0)
    .where('registration.noticeUntil', '>', timestampValue(after))
    .where('registration.noticeUntil', '<', timestampValue(before))
    .$if(cursor !== undefined, (qb) =>
      qb.where((eb) => {
        const { spaceId, noticeUntil } = cursor as PdsSpaceNotices
        const at = timestampValue(noticeUntil)
        return eb.or([
          eb('registration.noticeUntil', '>', at),
          eb.and([
            eb('registration.noticeUntil', '=', at),
            eb('registration.spaceId', '>', spaceId)
          ])
        ])
      })
    )
    .orderBy('registration.noticeUntil', 'asc')
    .orderBy('registration.spaceId', 'asc')
    .limit(limit)
    .execute()
  return rows.map((row) => ({
    spaceId: Number(row.spaceId),
    noticeUntil: Number(row.noticeUntil),
    authorityDid: row.authorityDid
  }))
}

/**
 * Records what a try of the notices came to: `delivered` are owed nothing more,
 * `dropped` are deleted and `failed` have been tried `attempt + 1` times. One
 * renewed, or owed another notice, while its call was open is left alone.
 */
export const settlePdsSpaceNotices = async (
  db: Db,
  {
    spaceId,
    noticeUntil,
    attempt,
    delivered,
    dropped,
    failed
  }: PdsSpaceNotices & {
    attempt: number
    delivered: number[]
    dropped: number[]
    failed: number[]
  }
): Promise<void> =>
  inTransaction(db, async (trx) => {
    // Held first, a deleted one too, as everything that changes several of its
    // registrations does, so no two of them wait for each other.
    await forUpdate(
      trx,
      trx.selectFrom('pds_spaces').select('id').where('id', '=', spaceId)
    ).execute()
    const batchSize = getWhereInBatchSize(trx, 8)
    for (const ids of chunkArray(dropped, batchSize)) {
      await trx
        .deleteFrom('pds_space_notify_registrations')
        .where('id', 'in', ids)
        .where('spaceId', '=', spaceId)
        .where('pendingNotice', 'is not', null)
        .where('noticeUntil', '=', timestampValue(noticeUntil))
        .execute()
    }
    for (const [settled, change] of [
      [
        delivered,
        { pendingNotice: null, noticeAttempts: 0, noticeUntil: null }
      ],
      [failed, { noticeAttempts: attempt + 1 }]
    ] as const) {
      for (const ids of chunkArray([...settled], batchSize)) {
        await trx
          .updateTable('pds_space_notify_registrations')
          .set(change)
          .where('id', 'in', ids)
          .where('spaceId', '=', spaceId)
          .where('pendingNotice', 'is not', null)
          .where('noticeUntil', '=', timestampValue(noticeUntil))
          .execute()
      }
    }
  })

/** Retention: ops older than `before`, every space. */
export const deletePdsSpaceRecordOpsBefore = async (
  db: Db,
  { before }: { before: Date | number }
): Promise<number> => {
  const result = await db
    .deleteFrom('pds_space_record_oplog')
    .where('createdAt', '<', timestampValue(before))
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

// A space URI holds no newline, so the pair has one spelling.
const revokedCredentialKey = (space: string, jti: string) =>
  createHash('sha256').update(`${space}\n${jti}`).digest('base64url')

/**
 * Records the space credentials `jtis` of `space` as revoked until
 * `expiresAt`; one already recorded keeps the new expiry. Sorted and without
 * duplicates: PostgreSQL refuses to update a row twice in one upsert, and two
 * calls that take the same rows in another order could deadlock.
 */
export const addPdsSpaceRevokedCredentials = async (
  db: Db,
  {
    space,
    jtis,
    expiresAt
  }: { space: string; jtis: string[]; expiresAt: Date | number }
): Promise<void> => {
  const keys = Array.from(
    new Set(jtis.map((jti) => revokedCredentialKey(space, jti)))
  ).sort()
  if (keys.length === 0) return
  const rows = keys.map((credentialKey) => ({
    credentialKey,
    expiresAt: toDate(expiresAt)
  }))
  await inTransaction(db, async (trx) => {
    for (const chunk of chunkArray(rows, getInsertBatchSize(trx, rows[0]))) {
      await trx
        .insertInto('pds_space_revoked_credentials')
        .values(chunk)
        .onConflict((oc) =>
          oc
            .column('credentialKey')
            .doUpdateSet({ expiresAt: toDate(expiresAt) })
        )
        .execute()
    }
  })
}

/** Whether `space`'s credential `jti` is revoked at `now`. */
export const isPdsSpaceCredentialRevoked = async (
  db: Db,
  { space, jti, now }: { space: string; jti: string; now?: Date | number }
): Promise<boolean> => {
  const row = await db
    .selectFrom('pds_space_revoked_credentials')
    .select('credentialKey')
    .where('credentialKey', '=', revokedCredentialKey(space, jti))
    .where('expiresAt', '>', timestampValue(toDate(now)))
    .executeTakeFirst()
  return row !== undefined
}

/** Retention: revoked credentials that expired before `before`. */
export const deleteExpiredPdsSpaceRevokedCredentials = async (
  db: Db,
  { before }: { before: Date | number }
): Promise<number> => {
  const result = await db
    .deleteFrom('pds_space_revoked_credentials')
    .where('expiresAt', '<', timestampValue(before))
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

/** Retention: registrations nothing is owed to any more, every space. */
export const deleteExpiredPdsSpaceNotifyRegistrations = async (
  db: Db,
  {
    lapsedBefore,
    noticeBefore
  }: { lapsedBefore: Date | number; noticeBefore: Date | number }
): Promise<number> => {
  const result = await db
    .deleteFrom('pds_space_notify_registrations')
    .where((eb) =>
      eb.or([
        eb.and([
          eb('pendingNotice', 'is', null),
          eb('expiresAt', '<', timestampValue(lapsedBefore))
        ]),
        eb.and([
          eb('pendingNotice', 'is not', null),
          eb('noticeUntil', '<', timestampValue(noticeBefore))
        ])
      ])
    )
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

// An account's copy of another authority's space that lost its last record, and
// whose ops have been pruned: what is left is a name in `listSpaces`.
const isEmptySpaceCopy =
  (before: string) => (eb: ExpressionBuilder<DB, 'pds_spaces'>) =>
    eb.and([
      eb('pds_spaces.authorityDid', '!=', eb.ref('pds_spaces.did')),
      eb('pds_spaces.rev', '<', before),
      ...(['pds_space_records', 'pds_space_record_oplog'] as const).map(
        (table) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom(table)
                .select(sql`1`.as('one'))
                .whereRef(`${table}.spaceId`, '=', 'pds_spaces.id')
            )
          )
      )
    ])

/** Retention: empty copies last written before the rev `before`. */
export const listEmptyPdsSpaceCopies = async (
  db: Db,
  { before, limit }: { before: string; limit: number }
): Promise<{ spaceId: number; did: string }[]> => {
  const rows = await db
    .selectFrom('pds_spaces')
    .select(['id', 'did'])
    .where(isEmptySpaceCopy(before))
    .orderBy('id', 'asc')
    .limit(limit)
    .execute()
  return rows.map((row) => ({ spaceId: Number(row.id), did: row.did }))
}

/** Deletes the copies among `spaceIds` that are empty still. */
export const deleteEmptyPdsSpaceCopies = async (
  db: Db,
  { did, spaceIds, before }: { did: string; spaceIds: number[]; before: string }
): Promise<number> => {
  let deleted = 0
  for (const ids of chunkArray(spaceIds, getWhereInBatchSize(db, 2))) {
    const result = await db
      .deleteFrom('pds_spaces')
      .where('did', '=', did)
      .where('id', 'in', ids)
      .where(isEmptySpaceCopy(before))
      .executeTakeFirst()
    deleted += Number(result.numDeletedRows)
  }
  return deleted
}

export const getPdsSpaceBlob = async (
  db: Db,
  { did, spaceId, cid }: { did: string; spaceId: number; cid: string }
): Promise<PdsBlob | null> => {
  const row = await db
    .selectFrom('pds_blobs')
    .selectAll()
    .where('did', '=', did)
    .where('cid', '=', cid)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('pds_space_record_blobs')
          .select(sql`1`.as('one'))
          .where('pds_space_record_blobs.spaceId', '=', spaceId)
          .whereRef('pds_space_record_blobs.did', '=', 'pds_blobs.did')
          .whereRef('pds_space_record_blobs.blobCid', '=', 'pds_blobs.cid')
      )
    )
    .executeTakeFirst()
  return row ? toBlob(row) : null
}

export const listPdsSpaceBlobs = async (
  db: Db,
  {
    spaceId,
    cursor,
    limit
  }: { spaceId: number; cursor?: string; limit?: number }
): Promise<{ cids: string[]; cursor?: string }> => {
  const pageSize = clampLimit(limit, 500)
  let query = db
    .selectFrom('pds_space_record_blobs')
    .select('blobCid')
    .distinct()
    .where('spaceId', '=', spaceId)
  if (cursor !== undefined) {
    query = query.where('blobCid', '>', cursor)
  }
  const rows = await query
    .orderBy('blobCid', 'asc')
    .limit(pageSize + 1)
    .execute()
  const hasMore = rows.length > pageSize
  const cids = (hasMore ? rows.slice(0, pageSize) : rows).map(
    (row) => row.blobCid
  )
  return { cids, cursor: hasMore ? cids[cids.length - 1] : undefined }
}

// Helpers for `queries.ts`.

/**
 * A space record names the blob. Such a blob is in use (not staged, not
 * pruned) but not public: only `pds_record_blobs` makes a blob public.
 */
export const isSpaceReferencedBlob = (eb: ExpressionBuilder<DB, 'pds_blobs'>) =>
  eb.exists(
    eb
      .selectFrom('pds_space_record_blobs')
      .select(sql`1`.as('one'))
      .whereRef('pds_space_record_blobs.did', '=', 'pds_blobs.did')
      .whereRef('pds_space_record_blobs.blobCid', '=', 'pds_blobs.cid')
  )

/**
 * Deletes the DID's blobs among `cids` that no public record and no space
 * record names, and returns their storage keys. Run it in the transaction
 * that removed the references.
 */
export const deleteUnreferencedPdsBlobs = async (
  trx: Db,
  { did, cids }: { did: string; cids: string[] }
): Promise<string[]> => {
  const storageKeys: string[] = []
  const unique = Array.from(new Set(cids))
  for (const chunk of chunkArray(unique, getWhereInBatchSize(trx, 1))) {
    const deleted = await trx
      .deleteFrom('pds_blobs')
      .where('did', '=', did)
      .where('cid', 'in', chunk)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('pds_record_blobs')
              .select(sql`1`.as('one'))
              .whereRef('pds_record_blobs.did', '=', 'pds_blobs.did')
              .whereRef('pds_record_blobs.blobCid', '=', 'pds_blobs.cid')
          )
        )
      )
      .where((eb) => eb.not(isSpaceReferencedBlob(eb)))
      .returning('storageKey')
      .execute()
    for (const row of deleted) storageKeys.push(row.storageKey)
  }
  return storageKeys
}

/**
 * Deletes a space's ops and blob references, and its records but those of the
 * `keep` collections (which name no blobs); returns the blob CIDs.
 */
const deleteSpaceContent = async (
  trx: Db,
  spaceId: number,
  keep: readonly string[] = []
): Promise<string[]> => {
  const blobs = await trx
    .deleteFrom('pds_space_record_blobs')
    .where('spaceId', '=', spaceId)
    .returning('blobCid')
    .execute()
  await trx
    .deleteFrom('pds_space_records')
    .where('spaceId', '=', spaceId)
    .$if(keep.length > 0, (qb) => qb.where('collection', 'not in', keep))
    .execute()
  await trx
    .deleteFrom('pds_space_record_oplog')
    .where('spaceId', '=', spaceId)
    .execute()
  return blobs.map((row) => row.blobCid)
}

/**
 * Deletes every space row of the DID: its records, ops, blob references and
 * spaces (its copies of other authorities' too), and the members, writers and
 * notification registrations of the spaces it is the authority of (no notice is
 * sent: a syncer learns of the deletion from the account's own event). For the
 * account deletions in `queries.ts`, inside their transaction; the blob rows
 * and files go with the account's `pds_blobs`.
 */
export const deletePdsSpaceRowsForDid = async (
  trx: Db,
  { did }: { did: string }
): Promise<void> => {
  // Held first: a registration being stored lands before the deletes below or
  // finds no space.
  await forUpdate(
    trx,
    trx
      .selectFrom('pds_spaces')
      .select('id')
      .where('did', '=', did)
      .orderBy('id', 'asc')
  ).execute()
  for (const table of [
    'pds_space_record_oplog',
    'pds_space_members',
    'pds_space_writers',
    'pds_space_notify_registrations'
  ] as const) {
    await trx
      .deleteFrom(table)
      .where('spaceId', 'in', (eb) =>
        eb.selectFrom('pds_spaces').select('id').where('did', '=', did)
      )
      .execute()
  }
  await trx
    .deleteFrom('pds_space_record_blobs')
    .where('did', '=', did)
    .execute()
  await trx.deleteFrom('pds_space_records').where('did', '=', did).execute()
  await trx.deleteFrom('pds_spaces').where('did', '=', did).execute()
}

export const pdsSpaceQueries = {
  createPdsSpace,
  getPdsSpace,
  getPdsSpaceById,
  listPdsSpaces,
  configurePdsSpace,
  getPdsSpaceMember,
  listPdsSpaceMembers,
  countPdsSpaceMembers,
  deletePdsSpace,
  getPdsSpaceRecord,
  listPdsSpaceRecords,
  listPdsSpaceCollections,
  commitPdsSpaceWrite,
  listPdsSpaceRecordOps,
  getPdsSpaceRev,
  recordPdsSpaceWriter,
  removePdsSpaceWriter,
  listPdsSpaceWriters,
  getPdsSpaceWriterAt,
  hasPdsSpaceNotifyRegistration,
  countPdsSpaceNotifyRegistrations,
  putPdsSpaceNotifyRegistration,
  deletePdsSpaceNotifyRegistration,
  hasPdsSpaceUpdateAudience,
  listPdsSpaceNotifyRegistrations,
  claimLapsedPdsSpaceNotifyRegistrations,
  listPdsSpaceNotices,
  listUntriedPdsSpaceNotices,
  settlePdsSpaceNotices,
  deletePdsSpaceRecordOpsBefore,
  addPdsSpaceRevokedCredentials,
  isPdsSpaceCredentialRevoked,
  deleteExpiredPdsSpaceRevokedCredentials,
  deleteExpiredPdsSpaceNotifyRegistrations,
  listEmptyPdsSpaceCopies,
  deleteEmptyPdsSpaceCopies,
  getPdsSpaceBlob,
  listPdsSpaceBlobs
}
