import {
  type ExpressionBuilder,
  type SelectQueryBuilder,
  type Selectable,
  sql
} from 'kysely'

import { blueskyOwnerIdOf } from '@/lib/database/domains/blueskyAccount/owner'
import { establishHostedOwnership } from '@/lib/database/domains/blueskyAccount/ownership'
import {
  deletePdsSpaceRowsForDid,
  deleteUnreferencedPdsBlobs,
  isSpaceReferencedBlob,
  pdsSpaceQueries
} from '@/lib/database/domains/pds/spaces'
import type {
  AppendPdsEventParams,
  AuthorizePdsOAuthRequestParams,
  CommitPdsRepoWriteParams,
  CommitPdsRepoWriteResult,
  CreateApprovedPdsOAuthSessionParams,
  CreatePdsAppPasswordParams,
  CreatePdsBlobParams,
  CreatePdsOAuthRequestParams,
  CreatePdsOAuthSessionParams,
  CreatePdsPendingAccountResult,
  CreatePdsRepoParams,
  CreatePdsSessionParams,
  GetPdsPreferencesParams,
  GetPdsRepoByHandleParams,
  GetPdsRepoParams,
  InitializePdsRepoParams,
  InitializePdsRepoResult,
  ListDeletedPdsReposBeforeParams,
  ListPdsBlobsParams,
  ListPdsBlocksParams,
  ListPdsEventsParams,
  ListPdsRecordsParams,
  ListPdsRecordsSinceRevParams,
  ListPdsReposParams,
  PdsAppPassword,
  PdsAppPasswordSummary,
  PdsBacklinkInput,
  PdsBacklinkRecord,
  PdsBlob,
  PdsBlock,
  PdsEvent,
  PdsEventSeqBounds,
  PdsEventType,
  PdsOAuthAuthorizedClient,
  PdsOAuthClientAuth,
  PdsOAuthRequest,
  PdsOAuthSession,
  PdsPendingAccount,
  PdsPreferences,
  PdsRecord,
  PdsReplacedRefreshToken,
  PdsRepo,
  PdsRepoContentCounts,
  PdsRepoKemKey,
  PdsRepoStatus,
  PdsSession,
  PublishPdsRepoKemKeyParams,
  PutPdsBlocksParams,
  PutPdsPreferencesParams,
  RotatePdsOAuthSessionParams,
  RotatePdsSessionRefreshParams,
  UpdatePdsRepoHeadParams,
  UpdatePdsRepoIdentityParams,
  UpsertPdsRecordParams
} from '@/lib/database/domains/pds/types'
import {
  type DB,
  type Db,
  inTransaction,
  isInTransaction
} from '@/lib/database/kysely'
import type {
  PdsAppPasswords,
  PdsBlobs,
  PdsBlocks,
  PdsEvents,
  PdsOauthRequests,
  PdsOauthSessions,
  PdsRecords,
  PdsRepos,
  PdsSessions
} from '@/lib/database/kysely/db'
import {
  acquirePostgresAdvisoryXactLock,
  byteLength,
  getDialectName,
  notifyPostgresChannel,
  timestampValue
} from '@/lib/database/kysely/dialect'
import { chunkArray, getWhereInBatchSize } from '@/lib/database/kysely/inList'
import { isLocalActorAt } from '@/lib/database/kysely/visibility/localActor'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import {
  MAX_PDS_WRITES_PER_COMMIT,
  PDS_EVENTS_APPEND_LOCK_KEY,
  PDS_EVENTS_NOTIFY_CHANNEL
} from '@/lib/services/pds/constants'
import {
  oauthScopesCover,
  splitOAuthScopes
} from '@/lib/utils/blueskyOAuthScopes'

const MAX_LIST_LIMIT = 1000
// 5 columns per pds_blocks row -> 100 rows = 500 parameters (< SQLite 999 limit).
const BLOCK_INSERT_BATCH_SIZE = 100
// 3 columns per pds_record_blobs row -> 200 rows = 600 parameters (< SQLite 999 limit).
const RECORD_BLOB_INSERT_BATCH_SIZE = 200

const clampLimit = (limit: number, fallback: number): number => {
  if (!Number.isFinite(limit) || limit < 1) return fallback
  return Math.min(Math.floor(limit), MAX_LIST_LIMIT)
}

const toDate = (value: Date | number | undefined): Date => {
  if (value === undefined) return new Date()
  return value instanceof Date ? value : new Date(value)
}

const toBuffer = (data: Uint8Array | Buffer): Buffer =>
  Buffer.isBuffer(data)
    ? data
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength)

const PDS_REPO_COLUMNS = [
  'did',
  'actorId',
  'domain',
  'signingKeyDid',
  'rootCid',
  'rev',
  'status',
  'handle',
  'recoveryKeyDid',
  'plcOperation',
  'createdAt',
  'updatedAt'
] as const

type PdsRepoRow = Pick<Selectable<PdsRepos>, (typeof PDS_REPO_COLUMNS)[number]>

const toRepo = (row: PdsRepoRow): PdsRepo => ({
  did: row.did,
  actorId: row.actorId,
  domain: row.domain,
  signingKeyDid: row.signingKeyDid,
  rootCid: row.rootCid ?? null,
  rev: row.rev ?? null,
  status: row.status as PdsRepoStatus,
  handle: row.handle ?? null,
  recoveryKeyDid: row.recoveryKeyDid ?? null,
  plcOperation: row.plcOperation ?? null,
  createdAt: getCompatibleTime(row.createdAt),
  updatedAt: getCompatibleTime(row.updatedAt)
})

const toBlock = (row: Selectable<PdsBlocks>): PdsBlock => ({
  did: row.did,
  cid: row.cid,
  bytes: toBuffer(row.bytes),
  repoRev: row.repoRev,
  createdAt: getCompatibleTime(row.createdAt)
})

const toRecord = (row: Selectable<PdsRecords>): PdsRecord => ({
  did: row.did,
  collection: row.collection,
  rkey: row.rkey,
  cid: row.cid,
  repoRev: row.repoRev,
  indexedAt: getCompatibleTime(row.indexedAt)
})

const toEvent = (row: Selectable<PdsEvents>): PdsEvent => ({
  seq: Number(row.seq),
  did: row.did,
  type: row.type as PdsEventType,
  payload: toBuffer(row.payload),
  createdAt: getCompatibleTime(row.createdAt)
})

const toBlob = (row: Selectable<PdsBlobs>): PdsBlob => ({
  did: row.did,
  cid: row.cid,
  mimeType: row.mimeType,
  size: Number(row.size),
  storageKey: row.storageKey,
  createdAt: getCompatibleTime(row.createdAt)
})

export const createPdsRepo = async (
  db: Db,
  {
    did,
    actorId,
    domain,
    signingKey,
    signingKeyDid,
    rootCid = null,
    rev = null,
    status = 'active',
    handle = null,
    plcOperation = null
  }: CreatePdsRepoParams
): Promise<PdsRepo> => {
  const now = new Date()
  const row = await db
    .insertInto('pds_repos')
    .values({
      did,
      actorId,
      domain,
      signingKey,
      signingKeyDid,
      rootCid,
      rev,
      status,
      // Stored lowercase: `getPdsRepoByHandle` and the unique index on live
      // handles compare it as is.
      handle: handle?.toLowerCase() ?? null,
      plcOperation,
      createdAt: now,
      updatedAt: now
    })
    .returning(PDS_REPO_COLUMNS)
    .executeTakeFirstOrThrow()
  return toRepo(row)
}

export const getPdsRepo = async (
  db: Db,
  params: GetPdsRepoParams
): Promise<PdsRepo | null> => {
  const query = db.selectFrom('pds_repos').select(PDS_REPO_COLUMNS)
  const row = await (
    'did' in params && params.did !== undefined
      ? query.where('did', '=', params.did)
      : // The repo of the actor's owner: the profile's own on the old shape,
        // the merged Bluesky actor's on the new one (blueskyAccount/owner.ts).
        // One still on the profile while a merge row exists is found too,
        // after the owner's.
        query
          .where((eb) =>
            eb.or([
              eb('actorId', '=', blueskyOwnerIdOf(db, params.actorId)),
              eb('actorId', '=', params.actorId)
            ])
          )
          .orderBy((eb) =>
            eb.case().when('actorId', '=', params.actorId).then(1).else(0).end()
          )
  ).executeTakeFirst()
  return row ? toRepo(row) : null
}

export const getPdsRepoSigningKey = async (
  db: Db,
  { did }: { did: string }
): Promise<string | null> => {
  const row = await db
    .selectFrom('pds_repos')
    .select('signingKey')
    .where('did', '=', did)
    .executeTakeFirst()
  return row?.signingKey ?? null
}

/**
 * The account's encrypted KEM key, read only here: like the signing key, it is
 * not one of `PDS_REPO_COLUMNS`.
 */
export const getPdsRepoKemKey = async (
  db: Db,
  { did }: { did: string }
): Promise<PdsRepoKemKey | null> => {
  const row = await db
    .selectFrom('pds_repos')
    .select(['kemKey', 'kemKeyDid', 'kemPublishedAt'])
    .where('did', '=', did)
    .executeTakeFirst()
  if (!row?.kemKey || !row.kemKeyDid) return null
  return {
    kemKey: row.kemKey,
    kemKeyDid: row.kemKeyDid,
    kemPublishedAt:
      row.kemPublishedAt === null ? null : Number(row.kemPublishedAt)
  }
}

export const setPdsRepoKemKey = async (
  db: Db,
  { did, kemKey, kemKeyDid }: { did: string; kemKey: string; kemKeyDid: string }
): Promise<boolean> => {
  const result = await db
    .updateTable('pds_repos')
    .set({ kemKey, kemKeyDid, kemPublishedAt: null })
    .where('did', '=', did)
    .where('kemKey', 'is', null)
    .where('status', '!=', 'deleted')
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

export const publishPdsRepoKemKey = async (
  db: Db,
  { did, kemKeyDid, plcOperation, event }: PublishPdsRepoKemKeyParams
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const now = new Date()
    const result = await trx
      .updateTable('pds_repos')
      .set({ plcOperation, kemPublishedAt: now, updatedAt: now })
      .where('did', '=', did)
      .where('kemKeyDid', '=', kemKeyDid)
      .where('status', '!=', 'deleted')
      .executeTakeFirst()
    if (Number(result.numUpdatedRows) === 0) return false
    await appendPdsEvent(trx, { did, ...event })
    return true
  })

const PDS_PENDING_ACCOUNT_COLUMNS = [
  'pds_pending_accounts.actorId',
  'pds_pending_accounts.did',
  'pds_pending_accounts.domain',
  'pds_pending_accounts.handle',
  'pds_pending_accounts.signingKey',
  'pds_pending_accounts.plcOperation',
  'pds_pending_accounts.createdAt'
] as const

const toPendingAccount = (row: {
  actorId: string
  did: string
  domain: string
  handle: string
  signingKey: string
  plcOperation: string
  createdAt: unknown
}): PdsPendingAccount => ({
  actorId: row.actorId,
  did: row.did,
  domain: row.domain,
  handle: row.handle,
  signingKey: row.signingKey,
  plcOperation: row.plcOperation,
  createdAt: getCompatibleTime(row.createdAt as Date)
})

export const getPdsPendingAccount = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<PdsPendingAccount | null> => {
  const row = await db
    .selectFrom('pds_pending_accounts')
    .select(PDS_PENDING_ACCOUNT_COLUMNS)
    .where('actorId', '=', actorId)
    .executeTakeFirst()
  return row ? toPendingAccount(row) : null
}

export const getPdsPendingAccountByHandle = async (
  db: Db,
  { handle }: { handle: string }
): Promise<PdsPendingAccount | null> => {
  const normalized = handle.trim().toLowerCase()
  if (!normalized) return null
  // A pending account whose actor is gone reserves nothing.
  const row = await db
    .selectFrom('pds_pending_accounts')
    .innerJoin('actors', 'actors.id', 'pds_pending_accounts.actorId')
    .select(PDS_PENDING_ACCOUNT_COLUMNS)
    .where('pds_pending_accounts.handle', '=', normalized)
    .executeTakeFirst()
  return row ? toPendingAccount(row) : null
}

export const createPdsPendingAccount = async (
  db: Db,
  params: Omit<PdsPendingAccount, 'createdAt'>
): Promise<CreatePdsPendingAccountResult> => {
  const handle = params.handle.trim().toLowerCase()
  try {
    return await inTransaction(db, async (trx) => {
      const live = await trx
        .selectFrom('pds_repos')
        .select('did')
        .where('handle', '=', handle)
        .where('status', '!=', 'deleted')
        .executeTakeFirst()
      if (live) return 'handle_taken' as const
      // A row left by an actor that is gone frees its handle.
      await trx
        .deleteFrom('pds_pending_accounts')
        .where('handle', '=', handle)
        .where('actorId', 'not in', trx.selectFrom('actors').select('id'))
        .execute()
      if (
        await trx
          .selectFrom('pds_pending_accounts')
          .select('actorId')
          .where('actorId', '=', params.actorId)
          .executeTakeFirst()
      ) {
        return 'actor_pending' as const
      }
      await trx
        .insertInto('pds_pending_accounts')
        .values({ ...params, handle, createdAt: new Date() })
        .execute()
      return 'created' as const
    })
  } catch (error) {
    if (isUniqueConstraintError(error)) return 'handle_taken'
    throw error
  }
}

export const deletePdsPendingAccount = async (
  db: Db,
  { actorId, did }: { actorId: string; did: string }
): Promise<void> => {
  await db
    .deleteFrom('pds_pending_accounts')
    .where('actorId', '=', actorId)
    .where('did', '=', did)
    .execute()
}

export const getPdsRepoByHandle = async (
  db: Db,
  { handle, domain }: GetPdsRepoByHandleParams
): Promise<PdsRepo | null> => {
  const normalized = handle.trim().toLowerCase()
  if (!normalized) return null
  let query = db
    .selectFrom('pds_repos')
    .select(PDS_REPO_COLUMNS)
    .where('handle', '=', normalized)
  if (domain !== undefined) query = query.where('domain', '=', domain)
  const row = await query
    // A tombstone keeps its handle, which a new account may take again.
    .where('status', '!=', 'deleted')
    .executeTakeFirst()
  return row ? toRepo(row) : null
}

export const listPdsRepos = async (
  db: Db,
  { domain, cursor, limit = 500 }: ListPdsReposParams = {}
): Promise<{ repos: PdsRepo[]; cursor?: string }> => {
  const pageSize = clampLimit(limit, 500)
  let query = db.selectFrom('pds_repos').select(PDS_REPO_COLUMNS)
  if (domain !== undefined) {
    query = query.where('domain', '=', domain)
  }
  if (cursor) {
    query = query.where('did', '>', cursor)
  }
  const rows = await query
    .orderBy('did', 'asc')
    .limit(pageSize + 1)
    .execute()

  const hasMore = rows.length > pageSize
  const slice = hasMore ? rows.slice(0, pageSize) : rows
  return {
    repos: slice.map(toRepo),
    cursor: hasMore ? slice[slice.length - 1]?.did : undefined
  }
}

/**
 * The DIDs of tombstone rows (`status = 'deleted'`) whose `updatedAt` is older
 * than `before`, oldest first. Retention deletes these once the event window
 * has passed.
 */
export const listDeletedPdsReposBefore = async (
  db: Db,
  { before, limit = 500 }: ListDeletedPdsReposBeforeParams
): Promise<string[]> => {
  const rows = await db
    .selectFrom('pds_repos')
    .select('did')
    .where('status', '=', 'deleted')
    .where('updatedAt', '<', timestampValue(before))
    .orderBy('updatedAt', 'asc')
    .limit(clampLimit(limit, 500))
    .execute()
  return rows.map((row) => row.did)
}

export const updatePdsRepoHead = async (
  db: Db,
  { did, rootCid, rev, expectedRev }: UpdatePdsRepoHeadParams
): Promise<boolean> => {
  let query = db
    .updateTable('pds_repos')
    .set({ rootCid, rev, updatedAt: new Date() })
    .where('did', '=', did)
  query =
    expectedRev === null
      ? query.where('rev', 'is', null)
      : query.where('rev', '=', expectedRev)
  const result = await query.executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

export const updatePdsRepoStatus = async (
  db: Db,
  {
    did,
    status,
    revokeCredentials,
    events = []
  }: {
    did: string
    status: PdsRepoStatus
    revokeCredentials?: 'sessions' | 'all'
    events?: Omit<AppendPdsEventParams, 'did'>[]
  }
): Promise<boolean> => {
  if (revokeCredentials || events.length > 0) {
    // The credentials and events go in the same transaction as the status
    // change, so a failure leaves neither.
    return inTransaction(db, async (trx) => {
      const changed = await updatePdsRepoStatus(trx, { did, status })
      if (changed) {
        if (revokeCredentials) {
          await deletePdsCredentialsForDid(trx, {
            did,
            includeAppPasswords: revokeCredentials === 'all'
          })
        }
        for (const event of events) {
          await appendPdsEvent(trx, { did, ...event })
        }
      }
      return changed
    })
  }
  const result = await db
    .updateTable('pds_repos')
    .set({
      status,
      updatedAt: new Date(),
      // A tombstone gives up the actor's unique slot, so the actor can host a
      // new account before retention removes the row; the firehose still
      // carries its `#account` events by DID.
      ...(status === 'deleted' ? { actorId: `deleted:${did}` } : {})
    })
    .where('did', '=', did)
    // A tombstone is final: no late write revives or rewrites it.
    .where('status', '!=', 'deleted')
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

export const updatePdsRepoIdentity = async (
  db: Db,
  { did, handle, recoveryKeyDid, plcOperation }: UpdatePdsRepoIdentityParams
): Promise<boolean> => {
  const updates: {
    updatedAt: Date
    handle?: string | null
    recoveryKeyDid?: string | null
    plcOperation?: string | null
  } = { updatedAt: new Date() }
  if (handle !== undefined) updates.handle = handle?.toLowerCase() ?? null
  if (recoveryKeyDid !== undefined) updates.recoveryKeyDid = recoveryKeyDid
  if (plcOperation !== undefined) updates.plcOperation = plcOperation

  const result = await db
    .updateTable('pds_repos')
    .set(updates)
    .where('did', '=', did)
    .where('status', '!=', 'deleted')
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

export const getPdsPreferences = async (
  db: Db,
  { did }: GetPdsPreferencesParams
): Promise<PdsPreferences | null> => {
  const row = await db
    .selectFrom('pds_preferences')
    .select('preferences')
    .where('did', '=', did)
    .executeTakeFirst()
  if (!row) return null
  return JSON.parse(row.preferences) as PdsPreferences
}

export const putPdsPreferences = async (
  db: Db,
  { did, preferences }: PutPdsPreferencesParams
): Promise<PdsPreferences> => {
  const serialized = JSON.stringify(preferences)
  const now = new Date()
  await db
    .insertInto('pds_preferences')
    .values({ did, preferences: serialized, updatedAt: now })
    .onConflict((oc) =>
      oc.column('did').doUpdateSet({
        preferences: serialized,
        updatedAt: now
      })
    )
    .execute()
  return preferences
}

export const putPdsBlocks = async (
  db: Db,
  { did, blocks }: PutPdsBlocksParams
): Promise<void> => {
  if (blocks.length === 0) return
  const now = new Date()
  // Deduplicate by cid within the batch (keeping the newest repoRev) so
  // PostgreSQL `ON CONFLICT DO UPDATE` never attempts to update the same row
  // twice in a single INSERT statement.
  const deduped = new Map<
    string,
    {
      did: string
      cid: string
      bytes: Buffer
      repoRev: string
      createdAt: Date
    }
  >()
  for (const block of blocks) {
    const existing = deduped.get(block.cid)
    if (!existing) {
      deduped.set(block.cid, {
        did,
        cid: block.cid,
        bytes: toBuffer(block.bytes),
        repoRev: block.repoRev,
        createdAt: now
      })
    } else if (block.repoRev > existing.repoRev) {
      existing.repoRev = block.repoRev
    }
  }
  const rows = Array.from(deduped.values())

  await inTransaction(db, async (trx) => {
    for (const chunk of chunkArray(rows, BLOCK_INSERT_BATCH_SIZE)) {
      await trx
        .insertInto('pds_blocks')
        .values(chunk)
        .onConflict((oc) =>
          oc.columns(['did', 'cid']).doUpdateSet({
            repoRev: sql<string>`CASE WHEN excluded.${sql.ref('repoRev')} > ${sql.ref('pds_blocks.repoRev')} THEN excluded.${sql.ref('repoRev')} ELSE ${sql.ref('pds_blocks.repoRev')} END`
          })
        )
        .execute()
    }
  })
}

export const getPdsBlocks = async (
  db: Db,
  { did, cids }: { did: string; cids: string[] }
): Promise<PdsBlock[]> => {
  const uniqueCids = Array.from(new Set(cids))
  if (uniqueCids.length === 0) return []

  const results: PdsBlock[] = []
  for (const chunk of chunkArray(uniqueCids, getWhereInBatchSize(db))) {
    const rows = await db
      .selectFrom('pds_blocks')
      .selectAll()
      .where('did', '=', did)
      .where('cid', 'in', chunk)
      .execute()
    for (const row of rows) {
      results.push(toBlock(row))
    }
  }
  return results
}

export const getPdsBlockSizes = async (
  db: Db,
  { did, cids }: { did: string; cids: string[] }
): Promise<Array<{ cid: string; byteLength: number }>> => {
  const uniqueCids = Array.from(new Set(cids))
  if (uniqueCids.length === 0) return []

  const results: Array<{ cid: string; byteLength: number }> = []
  for (const chunk of chunkArray(uniqueCids, getWhereInBatchSize(db))) {
    const rows = await db
      .selectFrom('pds_blocks')
      .select(['cid', byteLength(db, 'bytes').as('byteLength')])
      .where('did', '=', did)
      .where('cid', 'in', chunk)
      .execute()
    for (const row of rows) {
      results.push({
        cid: row.cid,
        byteLength: Number(row.byteLength)
      })
    }
  }
  return results
}

export const getPdsBlocksByRev = async (
  db: Db,
  {
    did,
    repoRev,
    sinceRev
  }: { did: string; repoRev?: string; sinceRev?: string }
): Promise<PdsBlock[]> => {
  let query = db.selectFrom('pds_blocks').selectAll().where('did', '=', did)
  if (repoRev !== undefined) {
    query = query.where('repoRev', '=', repoRev)
  } else if (sinceRev !== undefined) {
    query = query.where('repoRev', '>', sinceRev)
  }
  const rows = await query
    .orderBy('repoRev', 'asc')
    .orderBy('cid', 'asc')
    .execute()
  return rows.map(toBlock)
}

export const listPdsBlocks = async (
  db: Db,
  { did, sinceRev, cursor, limit = 500, maxBytes }: ListPdsBlocksParams
): Promise<{ blocks: PdsBlock[]; cursor?: string }> => {
  const pageSize = clampLimit(limit, 500)
  const boundedMaxBytes =
    maxBytes !== undefined && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.floor(maxBytes)
      : undefined

  if (boundedMaxBytes !== undefined) {
    let metaQuery = db
      .selectFrom('pds_blocks')
      .select(['cid', byteLength(db, 'bytes').as('byteLength')])
      .where('did', '=', did)
    if (sinceRev !== undefined) {
      metaQuery = metaQuery.where('repoRev', '>', sinceRev)
    }
    if (cursor) {
      metaQuery = metaQuery.where('cid', '>', cursor)
    }
    const metaRows = await metaQuery
      .orderBy('cid', 'asc')
      .limit(pageSize + 1)
      .execute()

    if (metaRows.length === 0) {
      return { blocks: [], cursor: undefined }
    }

    const selectedCids: string[] = []
    let accumulatedBytes = 0
    for (const row of metaRows) {
      if (selectedCids.length >= pageSize) break
      const rowBytes = Number(row.byteLength)
      if (
        selectedCids.length > 0 &&
        accumulatedBytes + rowBytes > boundedMaxBytes
      ) {
        break
      }
      selectedCids.push(row.cid)
      accumulatedBytes += rowBytes
    }

    const hasMore = selectedCids.length < metaRows.length
    const rows = await db
      .selectFrom('pds_blocks')
      .selectAll()
      .where('did', '=', did)
      .where('cid', 'in', selectedCids)
      .orderBy('cid', 'asc')
      .execute()

    return {
      blocks: rows.map(toBlock),
      cursor: hasMore ? selectedCids[selectedCids.length - 1] : undefined
    }
  }

  let query = db.selectFrom('pds_blocks').selectAll().where('did', '=', did)
  if (sinceRev !== undefined) {
    query = query.where('repoRev', '>', sinceRev)
  }
  if (cursor) {
    query = query.where('cid', '>', cursor)
  }
  const rows = await query
    .orderBy('cid', 'asc')
    .limit(pageSize + 1)
    .execute()

  const hasMore = rows.length > pageSize
  const slice = hasMore ? rows.slice(0, pageSize) : rows
  return {
    blocks: slice.map(toBlock),
    cursor: hasMore ? slice[slice.length - 1]?.cid : undefined
  }
}

export const upsertPdsRecord = async (
  db: Db,
  { did, collection, rkey, cid, repoRev, indexedAt }: UpsertPdsRecordParams
): Promise<PdsRecord> => {
  const timestamp = toDate(indexedAt)
  const row = await db
    .insertInto('pds_records')
    .values({
      did,
      collection,
      rkey,
      cid,
      repoRev,
      indexedAt: timestamp
    })
    .onConflict((oc) =>
      oc
        .columns(['did', 'collection', 'rkey'])
        .doUpdateSet({ cid, repoRev, indexedAt: timestamp })
    )
    .returningAll()
    .executeTakeFirstOrThrow()
  return toRecord(row)
}

export const deletePdsRecord = async (
  db: Db,
  { did, collection, rkey }: { did: string; collection: string; rkey: string }
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    await deletePdsRecordBacklinks(trx, { did, collection, rkey })
    const result = await trx
      .deleteFrom('pds_records')
      .where('did', '=', did)
      .where('collection', '=', collection)
      .where('rkey', '=', rkey)
      .executeTakeFirst()
    return Number(result.numDeletedRows) > 0
  })

export const getPdsRecord = async (
  db: Db,
  { did, collection, rkey }: { did: string; collection: string; rkey: string }
): Promise<PdsRecord | null> => {
  const row = await db
    .selectFrom('pds_records')
    .selectAll()
    .where('did', '=', did)
    .where('collection', '=', collection)
    .where('rkey', '=', rkey)
    .executeTakeFirst()
  return row ? toRecord(row) : null
}

export const listPdsRecords = async (
  db: Db,
  { did, collection, cursor, limit = 50, reverse = false }: ListPdsRecordsParams
): Promise<{ records: PdsRecord[]; cursor?: string }> => {
  const pageSize = clampLimit(limit, 50)
  let query = db
    .selectFrom('pds_records')
    .selectAll()
    .where('did', '=', did)
    .where('collection', '=', collection)

  if (cursor) {
    query = reverse
      ? query.where('rkey', '>', cursor)
      : query.where('rkey', '<', cursor)
  }

  const rows = await query
    .orderBy('rkey', reverse ? 'asc' : 'desc')
    .limit(pageSize + 1)
    .execute()

  const hasMore = rows.length > pageSize
  const slice = hasMore ? rows.slice(0, pageSize) : rows
  return {
    records: slice.map(toRecord),
    cursor: hasMore ? slice[slice.length - 1]?.rkey : undefined
  }
}

export const listPdsRecordsSinceRev = async (
  db: Db,
  { did, sinceRev, collections, limit = 10 }: ListPdsRecordsSinceRevParams
): Promise<PdsRecord[]> => {
  const pageSize = clampLimit(limit, 10)
  let query = db
    .selectFrom('pds_records')
    .selectAll()
    .where('did', '=', did)
    .where('repoRev', '>', sinceRev)
  if (collections && collections.length > 0) {
    query = query.where('collection', 'in', collections)
  }
  const rows = await query
    .orderBy('repoRev', 'desc')
    .orderBy('rkey', 'desc')
    .limit(pageSize)
    .execute()
  return rows.reverse().map(toRecord)
}

export const MAX_PDS_COLLECTIONS_LIMIT = MAX_LIST_LIMIT

export const listPdsCollections = async (
  db: Db,
  { did, limit = MAX_PDS_COLLECTIONS_LIMIT }: { did: string; limit?: number }
): Promise<string[]> => {
  const pageSize = clampLimit(limit, MAX_PDS_COLLECTIONS_LIMIT)
  const rows = await db
    .selectFrom('pds_records')
    .select('collection')
    .distinct()
    .where('did', '=', did)
    .orderBy('collection', 'asc')
    .limit(pageSize)
    .execute()
  return rows.map((row) => row.collection)
}

export const appendPdsEvent = async (
  db: Db,
  { did, type, payload, createdAt }: AppendPdsEventParams
): Promise<PdsEvent> => {
  const insertAndNotify = async (executor: Db): Promise<PdsEvent> => {
    await acquirePostgresAdvisoryXactLock(executor, PDS_EVENTS_APPEND_LOCK_KEY)
    const row = await executor
      .insertInto('pds_events')
      .values({
        did,
        type,
        payload: toBuffer(payload),
        createdAt: toDate(createdAt)
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    const event = toEvent(row)
    await notifyPostgresChannel(
      executor,
      PDS_EVENTS_NOTIFY_CHANNEL,
      String(event.seq)
    )
    return event
  }

  // On PostgreSQL, wrap standalone calls in a transaction so the advisory
  // lock, INSERT, and pg_notify always execute on the same connection and
  // commit atomically in sequence order.
  if (getDialectName(db) === 'postgres' && !isInTransaction(db)) {
    return inTransaction(db, insertAndNotify)
  }
  return insertAndNotify(db)
}

export const listPdsEvents = async (
  db: Db,
  {
    afterSeq = 0,
    limit = 100,
    maxBytes,
    did,
    domain,
    activeReposOnly = false
  }: ListPdsEventsParams = {}
): Promise<PdsEvent[]> => {
  const pageSize = clampLimit(limit, 100)
  const boundedMaxBytes =
    maxBytes !== undefined && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.floor(maxBytes)
      : undefined

  const executeFiltered = <O>(
    base: SelectQueryBuilder<DB, 'pds_events', O>
  ): Promise<O[]> => {
    let query = base.where('pds_events.seq', '>', afterSeq)
    if (did !== undefined) {
      query = query.where('pds_events.did', '=', did)
    }

    if (activeReposOnly) {
      const withRepo =
        domain !== undefined
          ? query
              .innerJoin('pds_repos', 'pds_repos.did', 'pds_events.did')
              .where('pds_repos.domain', '=', domain)
          : query.leftJoin('pds_repos', 'pds_repos.did', 'pds_events.did')

      // The owner's state, and the merged fediverse profile's while merged
      // (`getPdsRepoStatusActors` in blueskyAccount/owner.ts, as SQL).
      return withRepo
        .leftJoin('actors', 'actors.id', 'pds_repos.actorId')
        .leftJoin('accounts', 'accounts.id', 'actors.accountId')
        .leftJoin(
          'bluesky_profile_merges',
          'bluesky_profile_merges.blueskyActorId',
          'pds_repos.actorId'
        )
        .leftJoin(
          'actors as profile',
          'profile.id',
          'bluesky_profile_merges.apActorId'
        )
        .where((eb) =>
          eb.or([
            eb('pds_events.type', '=', 'account'),
            // A move out turns the repo deactivated and emits `#identity` as it
            // goes, so identity events must stream for a deactivated repo. A
            // suspended, disabled or pending repo's identity cannot change
            // while it is off, so its old `#identity` is not replayed.
            eb.and([
              eb('pds_events.type', '=', 'identity'),
              eb('pds_repos.status', '=', 'deactivated')
            ]),
            eb.and([
              eb('pds_repos.status', '=', 'active'),
              eb('actors.id', 'is not', null),
              eb('actors.suspendedAt', 'is', null),
              eb.or([
                eb('actors.deletionStatus', 'is', null),
                eb('actors.deletionStatus', '=', '')
              ]),
              eb.or([
                // Unmerged: a profile itself, never an account-owned Bluesky actor.
                eb.and([
                  eb('bluesky_profile_merges.apActorId', 'is', null),
                  eb.or([
                    eb('actors.network', 'is', null),
                    eb('actors.network', '!=', 'bluesky')
                  ])
                ]),
                eb.and([
                  eb('profile.accountId', '=', eb.ref('actors.accountId')),
                  isLocalActorAt(eb, 'profile'),
                  eb('profile.suspendedAt', 'is', null),
                  eb.or([
                    eb('profile.deletionStatus', 'is', null),
                    eb('profile.deletionStatus', '=', '')
                  ])
                ])
              ]),
              eb('accounts.id', 'is not', null),
              eb('accounts.disabledAt', 'is', null),
              eb('accounts.approvedAt', 'is not', null),
              eb.or([
                eb('accounts.verificationCode', 'is', null),
                eb('accounts.verificationCode', '=', ''),
                eb('accounts.emailVerified', '=', true)
              ])
            ])
          ])
        )
        .orderBy('pds_events.seq', 'asc')
        .limit(pageSize)
        .execute()
    }

    if (domain !== undefined) {
      return query
        .innerJoin('pds_repos', 'pds_repos.did', 'pds_events.did')
        .where('pds_repos.domain', '=', domain)
        .orderBy('pds_events.seq', 'asc')
        .limit(pageSize)
        .execute()
    }

    return query.orderBy('pds_events.seq', 'asc').limit(pageSize).execute()
  }

  if (boundedMaxBytes !== undefined) {
    const metaRows = await executeFiltered(
      db
        .selectFrom('pds_events')
        .select([
          'pds_events.seq',
          byteLength(db, 'pds_events.payload').as('byteLength')
        ])
    )

    if (metaRows.length === 0) {
      return []
    }

    const selectedSeqs: number[] = []
    let accumulatedBytes = 0
    for (const row of metaRows) {
      const rowBytes = Number(row.byteLength)
      if (
        selectedSeqs.length > 0 &&
        accumulatedBytes + rowBytes > boundedMaxBytes
      ) {
        break
      }
      selectedSeqs.push(Number(row.seq))
      accumulatedBytes += rowBytes
    }

    const events: PdsEvent[] = []
    for (const chunk of chunkArray(selectedSeqs, getWhereInBatchSize(db))) {
      const rows = await db
        .selectFrom('pds_events')
        .selectAll()
        .where('seq', 'in', chunk)
        .orderBy('seq', 'asc')
        .execute()
      for (const row of rows) {
        events.push(toEvent(row))
      }
    }
    return events
  }

  const rows = await executeFiltered(
    db.selectFrom('pds_events').selectAll('pds_events')
  )
  return rows.map(toEvent)
}

export const getPdsEventSeqBounds = async (
  db: Db
): Promise<PdsEventSeqBounds> => {
  const row = await db
    .selectFrom('pds_events')
    .select([
      sql<number | string | null>`min(${sql.ref('seq')})`.as('oldest'),
      sql<number | string | null>`max(${sql.ref('seq')})`.as('newest')
    ])
    .executeTakeFirst()

  return {
    oldest:
      row?.oldest === null || row?.oldest === undefined
        ? null
        : Number(row.oldest),
    newest:
      row?.newest === null || row?.newest === undefined
        ? null
        : Number(row.newest)
  }
}

export const deletePdsEventsBefore = async (
  db: Db,
  { before }: { before: Date | number }
): Promise<number> => {
  const result = await db
    .deleteFrom('pds_events')
    .where('createdAt', '<', timestampValue(before))
    // Keep the newest event so a relay reconnecting with its last cursor is
    // never told FutureCursor after a quiet week emptied the log.
    .where('seq', '<', sql<number>`(select max(seq) from pds_events)`)
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

export const createPdsBlob = async (
  db: Db,
  { did, cid, mimeType, size, storageKey, createdAt }: CreatePdsBlobParams
): Promise<PdsBlob> => {
  await db
    .insertInto('pds_blobs')
    .values({
      did,
      cid,
      mimeType,
      size,
      storageKey,
      createdAt: toDate(createdAt)
    })
    .onConflict((oc) => oc.columns(['did', 'cid']).doNothing())
    .execute()

  const row = await db
    .selectFrom('pds_blobs')
    .selectAll()
    .where('did', '=', did)
    .where('cid', '=', cid)
    .executeTakeFirstOrThrow()
  return toBlob(row)
}

/**
 * A public record names the blob. Only this makes a blob readable through
 * `sync.getBlob`/`sync.listBlobs` and the public read paths: a blob a space
 * record alone names stays private.
 */
const isPubliclyReferencedBlob = (eb: ExpressionBuilder<DB, 'pds_blobs'>) =>
  eb.exists(
    eb
      .selectFrom('pds_record_blobs')
      .select(sql`1`.as('one'))
      .whereRef('pds_record_blobs.did', '=', 'pds_blobs.did')
      .whereRef('pds_record_blobs.blobCid', '=', 'pds_blobs.cid')
  )

/**
 * A public or a space record names the blob: it is in use, so it is not
 * staged, not pruned and not deleted as unreferenced.
 */
const isReferencedBlob = (eb: ExpressionBuilder<DB, 'pds_blobs'>) =>
  eb.or([isPubliclyReferencedBlob(eb), isSpaceReferencedBlob(eb)])

export const getPdsBlob = async (
  db: Db,
  {
    did,
    cid,
    includeUnreferenced = false
  }: { did: string; cid: string; includeUnreferenced?: boolean }
): Promise<PdsBlob | null> => {
  let query = db
    .selectFrom('pds_blobs')
    .selectAll()
    .where('did', '=', did)
    .where('cid', '=', cid)
  if (!includeUnreferenced) {
    query = query.where(isPubliclyReferencedBlob)
  }
  const row = await query.executeTakeFirst()
  return row ? toBlob(row) : null
}

export const listPdsBlobs = async (
  db: Db,
  { did, since, cursor, limit = 500 }: ListPdsBlobsParams
): Promise<{ blobs: PdsBlob[]; cursor?: string }> => {
  const pageSize = clampLimit(limit, 500)
  let query = db.selectFrom('pds_blobs').selectAll().where('did', '=', did)
  if (since) {
    query = query.where('cid', 'in', (eb) =>
      eb
        .selectFrom('pds_record_blobs')
        .innerJoin('pds_records', (join) =>
          join
            .onRef('pds_records.did', '=', 'pds_record_blobs.did')
            .on(
              sql<boolean>`${sql.ref('pds_record_blobs.recordUri')} = ('at://' || ${sql.ref('pds_records.did')} || '/' || ${sql.ref('pds_records.collection')} || '/' || ${sql.ref('pds_records.rkey')})`
            )
        )
        .select('pds_record_blobs.blobCid')
        .where('pds_record_blobs.did', '=', did)
        .where('pds_records.repoRev', '>', since)
    )
  } else {
    query = query.where(isPubliclyReferencedBlob)
  }
  if (cursor) {
    query = query.where('cid', '>', cursor)
  }
  const rows = await query
    .orderBy('cid', 'asc')
    .limit(pageSize + 1)
    .execute()

  const hasMore = rows.length > pageSize
  const slice = hasMore ? rows.slice(0, pageSize) : rows
  return {
    blobs: slice.map(toBlob),
    cursor: hasMore ? slice[slice.length - 1]?.cid : undefined
  }
}

export const listPdsBlobStorageKeys = async (
  db: Db,
  { did }: { did: string }
): Promise<string[]> => {
  const rows = await db
    .selectFrom('pds_blobs')
    .select('storageKey')
    .where('did', '=', did)
    .execute()
  return rows.map((row) => row.storageKey)
}

export const deletePdsBlob = async (
  db: Db,
  {
    did,
    cid,
    storageKey,
    onlyUnreferenced = false,
    createdBefore
  }: {
    did: string
    cid: string
    storageKey?: string
    onlyUnreferenced?: boolean
    createdBefore?: Date | number
  }
): Promise<boolean> => {
  let query = db
    .deleteFrom('pds_blobs')
    .where('did', '=', did)
    .where('cid', '=', cid)
  if (storageKey !== undefined) {
    query = query.where('storageKey', '=', storageKey)
  }
  if (onlyUnreferenced) {
    query = query.where((eb) => eb.not(isReferencedBlob(eb)))
  }
  if (createdBefore !== undefined) {
    query = query.where('createdAt', '<', timestampValue(createdBefore))
  }
  const result = await query.executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}

/** Restarts an unreferenced blob's staging clock (a re-upload of it). */
export const refreshPdsBlobCreatedAt = async (
  db: Db,
  {
    did,
    cid,
    createdAt
  }: { did: string; cid: string; createdAt?: Date | number }
): Promise<void> => {
  await db
    .updateTable('pds_blobs')
    .set({ createdAt: toDate(createdAt) })
    .where('did', '=', did)
    .where('cid', '=', cid)
    .where((eb) => eb.not(isReferencedBlob(eb)))
    .execute()
}

/** Bytes the DID's blobs take, all of them and the unreferenced (staged) ones. */
export const getPdsBlobUsage = async (
  db: Db,
  { did }: { did: string }
): Promise<{ totalBytes: number; stagedBytes: number }> => {
  const row = await db
    .selectFrom('pds_blobs')
    .select((eb) => [
      sql<string | number | null>`sum(${sql.ref('pds_blobs.size')})`.as(
        'totalBytes'
      ),
      sql<
        string | number | null
      >`sum(case when ${eb.not(isReferencedBlob(eb))} then ${sql.ref('pds_blobs.size')} else 0 end)`.as(
        'stagedBytes'
      )
    ])
    .where('did', '=', did)
    .executeTakeFirst()
  return {
    totalBytes: Number(row?.totalBytes ?? 0),
    stagedBytes: Number(row?.stagedBytes ?? 0)
  }
}

/**
 * Unreferenced (staged) blobs created before `before`, oldest first, leaving
 * out the accounts in `excludeDids`.
 */
export const listStalePdsBlobs = async (
  db: Db,
  {
    before,
    limit,
    excludeDids = []
  }: { before: Date | number; limit: number; excludeDids?: string[] }
): Promise<Array<{ did: string; cid: string; storageKey: string }>> => {
  let query = db
    .selectFrom('pds_blobs')
    .select(['did', 'cid', 'storageKey'])
    .where('createdAt', '<', timestampValue(before))
    .where((eb) => eb.not(isReferencedBlob(eb)))
  if (excludeDids.length > 0) {
    query = query.where('did', 'not in', excludeDids)
  }
  return query
    .orderBy('createdAt', 'asc')
    .limit(clampLimit(limit, 100))
    .execute()
}

export const putPdsRecordBlobs = async (
  db: Db,
  {
    did,
    recordUri,
    blobCids
  }: { did: string; recordUri: string; blobCids: string[] }
): Promise<void> => {
  const uniqueCids = Array.from(new Set(blobCids))
  if (uniqueCids.length === 0) return

  const rows = uniqueCids.map((blobCid) => ({
    did,
    recordUri,
    blobCid
  }))

  await inTransaction(db, async (trx) => {
    for (const chunk of chunkArray(rows, RECORD_BLOB_INSERT_BATCH_SIZE)) {
      await trx
        .insertInto('pds_record_blobs')
        .values(chunk)
        .onConflict((oc) =>
          oc.columns(['did', 'recordUri', 'blobCid']).doNothing()
        )
        .execute()
    }
  })
}

export const deletePdsRecordBlobs = async (
  db: Db,
  { did, recordUri }: { did: string; recordUri: string }
): Promise<void> => {
  await db
    .deleteFrom('pds_record_blobs')
    .where('did', '=', did)
    .where('recordUri', '=', recordUri)
    .execute()
}

export const getPdsRecordBlobs = async (
  db: Db,
  { did, recordUri }: { did: string; recordUri: string }
): Promise<string[]> => {
  const rows = await db
    .selectFrom('pds_record_blobs')
    .select('blobCid')
    .where('did', '=', did)
    .where('recordUri', '=', recordUri)
    .orderBy('blobCid', 'asc')
    .execute()
  return rows.map((row) => row.blobCid)
}

export const putPdsRecordBacklinks = async (
  db: Db,
  {
    did,
    collection,
    rkey,
    backlinks
  }: {
    did: string
    collection: string
    rkey: string
    backlinks: PdsBacklinkInput[]
  }
): Promise<void> => {
  if (backlinks.length === 0) return
  const rows = backlinks.map(({ path, linkTo }) => ({
    did,
    collection,
    rkey,
    path,
    linkTo
  }))
  await db
    .insertInto('pds_backlinks')
    .values(rows)
    .onConflict((oc) =>
      oc.columns(['did', 'collection', 'rkey', 'path']).doUpdateSet({
        linkTo: (eb) => eb.ref('excluded.linkTo')
      })
    )
    .execute()
}

export const deletePdsRecordBacklinks = async (
  db: Db,
  { did, collection, rkey }: { did: string; collection: string; rkey: string }
): Promise<void> => {
  await db
    .deleteFrom('pds_backlinks')
    .where('did', '=', did)
    .where('collection', '=', collection)
    .where('rkey', '=', rkey)
    .execute()
}

export const buildFindPdsBacklinkRecordsQuery = (
  db: Db,
  {
    did,
    collection,
    path,
    linkTo
  }: {
    did: string
    collection: string
    path: string
    linkTo: string
  }
) =>
  db
    .selectFrom('pds_backlinks')
    .innerJoin('pds_records', (join) =>
      join
        .onRef('pds_records.did', '=', 'pds_backlinks.did')
        .onRef('pds_records.collection', '=', 'pds_backlinks.collection')
        .onRef('pds_records.rkey', '=', 'pds_backlinks.rkey')
    )
    .select([
      'pds_records.did',
      'pds_records.collection',
      'pds_records.rkey',
      'pds_records.cid'
    ])
    .where('pds_backlinks.did', '=', did)
    .where('pds_backlinks.collection', '=', collection)
    .where('pds_backlinks.path', '=', path)
    .where('pds_backlinks.linkTo', '=', linkTo)
    // Wrapping rkey keeps SQLite on the composite backlink index instead of
    // scanning the primary key by (did, collection) to avoid a temp sort.
    .orderBy(sql`coalesce(${sql.ref('pds_backlinks.rkey')}, '')`, 'asc')
    .limit(MAX_PDS_WRITES_PER_COMMIT + 1)

export const findPdsBacklinkRecords = async (
  db: Db,
  params: {
    did: string
    collection: string
    path: string
    linkTo: string
  }
): Promise<PdsBacklinkRecord[]> =>
  buildFindPdsBacklinkRecordsQuery(db, params).execute()

export const countPdsBlobReferences = async (
  db: Db,
  { did, blobCid }: { did: string; blobCid: string }
): Promise<number> => {
  const row = await db
    .selectFrom('pds_record_blobs')
    .select(sql<number>`count(*)`.as('count'))
    .where('did', '=', did)
    .where('blobCid', '=', blobCid)
    .executeTakeFirst()
  return Number(row?.count ?? 0)
}

/**
 * How much of `did`'s repo this server holds: its blocks, indexed records,
 * the distinct blobs its records reference, and the blobs stored.
 */
export const countPdsRepoContents = async (
  db: Db,
  { did }: { did: string }
): Promise<PdsRepoContentCounts> => {
  const count = async (
    table: 'pds_blocks' | 'pds_records' | 'pds_blobs'
  ): Promise<number> => {
    const row = await db
      .selectFrom(table)
      .select(sql<number>`count(*)`.as('count'))
      .where('did', '=', did)
      .executeTakeFirst()
    return Number(row?.count ?? 0)
  }
  const expected = await db
    .selectFrom('pds_record_blobs')
    .select(sql<number>`count(distinct ${sql.ref('blobCid')})`.as('count'))
    .where('did', '=', did)
    .executeTakeFirst()
  return {
    blocks: await count('pds_blocks'),
    records: await count('pds_records'),
    expectedBlobs: Number(expected?.count ?? 0),
    // Also counts blobs only a space record names, so it can exceed
    // expectedBlobs once the account uses spaces.
    importedBlobs: await count('pds_blobs')
  }
}

/**
 * Atomically initializes a new PDS repo: inserts `pds_repos` with its initial
 * head, writes the initial commit + MST blocks, and appends the initial events
 * (`identity`, `account`, `commit`, `sync`) in order.
 */
export const initializePdsRepo = async (
  db: Db,
  {
    did,
    actorId,
    domain,
    signingKey,
    signingKeyDid,
    rootCid,
    rev,
    status = 'active',
    handle = null,
    plcOperation = null,
    blocks,
    events
  }: InitializePdsRepoParams
): Promise<InitializePdsRepoResult> =>
  inTransaction(db, async (trx) => {
    // The repo supersedes the actor's pending account (the create it
    // finishes), in the same transaction, so none is left behind.
    await trx
      .deleteFrom('pds_pending_accounts')
      .where('actorId', '=', actorId)
      .execute()
    // `actorId` is the hosting profile; the Bluesky actor of the DID owns the
    // repo, merged with it, in the same transaction (blueskyAccount/owner.ts).
    const owner = await establishHostedOwnership(trx, {
      did,
      apActorId: actorId,
      handle
    })
    const repo = await createPdsRepo(trx, {
      did,
      actorId: owner,
      domain,
      signingKey,
      signingKeyDid,
      rootCid,
      rev,
      status,
      handle,
      plcOperation
    })

    if (blocks.length > 0) {
      await putPdsBlocks(trx, {
        did,
        blocks: blocks.map((block) => ({
          cid: block.cid,
          bytes: block.bytes,
          repoRev: rev
        }))
      })
    }

    const appendedEvents: PdsEvent[] = []
    for (const event of events) {
      appendedEvents.push(
        await appendPdsEvent(trx, {
          did,
          type: event.type,
          payload: event.payload,
          createdAt: event.createdAt
        })
      )
    }

    return { repo, events: appendedEvents }
  })

/**
 * Atomically writes a single repo commit: optimistic head update, new blocks,
 * record upserts/deletes with record-blob links, superseded block cleanup, and
 * the sequenced event.
 *
 * Updates the head first so PostgreSQL acquires the row lock on `pds_repos`
 * before any child write and returns `{ committed: false, event: null }` with
 * zero writes when `expectedRev` does not match.
 */
export const commitPdsRepoWrite = async (
  db: Db,
  {
    did,
    rootCid,
    rev,
    expectedRev,
    blocks,
    removedBlockCids,
    recordWrites,
    event,
    indexedAt
  }: CommitPdsRepoWriteParams
): Promise<CommitPdsRepoWriteResult> =>
  inTransaction(db, async (trx) => {
    const updated = await updatePdsRepoHead(trx, {
      did,
      rootCid,
      rev,
      expectedRev
    })
    if (!updated) {
      return { committed: false, event: null, deletedBlobStorageKeys: [] }
    }

    if (blocks.length > 0) {
      await putPdsBlocks(trx, {
        did,
        blocks: blocks.map((block) => ({
          cid: block.cid,
          bytes: block.bytes,
          repoRev: rev
        }))
      })
    }

    const candidateRemovedBlobCids = new Set<string>()
    for (const write of recordWrites) {
      const recordUri =
        write.recordUri ?? `at://${did}/${write.collection}/${write.rkey}`
      if (write.action === 'delete') {
        const previousBlobCids = await getPdsRecordBlobs(trx, {
          did,
          recordUri
        })
        for (const blobCid of previousBlobCids) {
          candidateRemovedBlobCids.add(blobCid)
        }
        await deletePdsRecord(trx, {
          did,
          collection: write.collection,
          rkey: write.rkey
        })
        await deletePdsRecordBlobs(trx, { did, recordUri })
      } else {
        await upsertPdsRecord(trx, {
          did,
          collection: write.collection,
          rkey: write.rkey,
          cid: write.cid,
          repoRev: rev,
          indexedAt
        })
        if (write.blobCids !== undefined) {
          const previousBlobCids = await getPdsRecordBlobs(trx, {
            did,
            recordUri
          })
          for (const blobCid of previousBlobCids) {
            candidateRemovedBlobCids.add(blobCid)
          }
          await deletePdsRecordBlobs(trx, { did, recordUri })
          if (write.blobCids.length > 0) {
            await putPdsRecordBlobs(trx, {
              did,
              recordUri,
              blobCids: write.blobCids
            })
          }
        }
        if (write.backlinks !== undefined) {
          if (write.action === 'update') {
            await deletePdsRecordBacklinks(trx, {
              did,
              collection: write.collection,
              rkey: write.rkey
            })
          }
          if (write.backlinks.length > 0) {
            await putPdsRecordBacklinks(trx, {
              did,
              collection: write.collection,
              rkey: write.rkey,
              backlinks: write.backlinks
            })
          }
        }
      }
    }

    // Only blobs no public and no space record names any more: a blob a
    // space record still uses stays, private.
    const deletedBlobStorageKeys = await deleteUnreferencedPdsBlobs(trx, {
      did,
      cids: Array.from(candidateRemovedBlobCids)
    })

    if (removedBlockCids && removedBlockCids.length > 0) {
      const addedCids = new Set(blocks.map((block) => block.cid))
      const candidateCids = Array.from(new Set(removedBlockCids)).filter(
        (cid) => !addedCids.has(cid)
      )

      if (candidateCids.length > 0) {
        const stillReferenced = new Set<string>()
        for (const chunk of chunkArray(
          candidateCids,
          getWhereInBatchSize(trx)
        )) {
          const rows = await trx
            .selectFrom('pds_records')
            .select('cid')
            .where('did', '=', did)
            .where('cid', 'in', chunk)
            .execute()
          for (const row of rows) {
            stillReferenced.add(row.cid)
          }
        }

        const cidsToDelete = candidateCids.filter(
          (cid) => !stillReferenced.has(cid)
        )
        for (const chunk of chunkArray(
          cidsToDelete,
          getWhereInBatchSize(trx)
        )) {
          await trx
            .deleteFrom('pds_blocks')
            .where('did', '=', did)
            .where('cid', 'in', chunk)
            .execute()
        }
      }
    }

    const appendedEvent = event
      ? await appendPdsEvent(trx, {
          did,
          type: event.type,
          payload: event.payload,
          createdAt: event.createdAt
        })
      : null

    return { committed: true, event: appendedEvent, deletedBlobStorageKeys }
  })

export const deletePdsRepoData = async (
  db: Db,
  { did }: { did: string }
): Promise<{ blobStorageKeys: string[] }> =>
  inTransaction(db, async (trx) => {
    const blobs = await trx
      .selectFrom('pds_blobs')
      .select('storageKey')
      .where('did', '=', did)
      .execute()
    await trx.deleteFrom('pds_record_blobs').where('did', '=', did).execute()
    await trx.deleteFrom('pds_blobs').where('did', '=', did).execute()
    // Keep the newest event even when it belongs to this repo: the firehose
    // needs a seq to answer a relay's last cursor with.
    await trx
      .deleteFrom('pds_events')
      .where('did', '=', did)
      .where('seq', '<', sql<number>`(select max(seq) from pds_events)`)
      .execute()
    await trx.deleteFrom('pds_backlinks').where('did', '=', did).execute()
    await trx.deleteFrom('pds_records').where('did', '=', did).execute()
    await trx.deleteFrom('pds_blocks').where('did', '=', did).execute()
    await trx.deleteFrom('pds_preferences').where('did', '=', did).execute()
    await deletePdsSpaceRowsForDid(trx, { did })
    await deletePdsCredentialsForDid(trx, { did, includeAppPasswords: true })
    await trx.deleteFrom('pds_repos').where('did', '=', did).execute()
    return { blobStorageKeys: blobs.map((blob) => blob.storageKey) }
  })

/**
 * Removes a repo's records, blocks, blobs, record-blob references,
 * preferences, space data, app passwords and app sessions, and clears its KEM
 * key, keeping the `pds_repos` tombstone row and its `pds_events` history.
 */
export const deletePdsRepoContent = async (
  db: Db,
  { did }: { did: string }
): Promise<{ blobStorageKeys: string[] }> =>
  inTransaction(db, async (trx) => {
    const blobs = await trx
      .selectFrom('pds_blobs')
      .select('storageKey')
      .where('did', '=', did)
      .execute()
    await trx.deleteFrom('pds_record_blobs').where('did', '=', did).execute()
    await trx.deleteFrom('pds_blobs').where('did', '=', did).execute()
    await trx.deleteFrom('pds_backlinks').where('did', '=', did).execute()
    await trx.deleteFrom('pds_records').where('did', '=', did).execute()
    await trx.deleteFrom('pds_blocks').where('did', '=', did).execute()
    await trx.deleteFrom('pds_preferences').where('did', '=', did).execute()
    await deletePdsSpaceRowsForDid(trx, { did })
    await trx
      .updateTable('pds_repos')
      .set({ kemKey: null, kemKeyDid: null, kemPublishedAt: null })
      .where('did', '=', did)
      .execute()
    await deletePdsCredentialsForDid(trx, { did, includeAppPasswords: true })
    return { blobStorageKeys: blobs.map((blob) => blob.storageKey) }
  })

const toAppPasswordSummary = (
  row: Pick<
    Selectable<PdsAppPasswords>,
    (typeof PDS_APP_PASSWORD_SUMMARY_COLUMNS)[number]
  >
): PdsAppPasswordSummary => ({
  id: row.id,
  did: row.did,
  name: row.name,
  privileged: Boolean(row.privileged),
  createdAt: getCompatibleTime(row.createdAt),
  lastUsedAt: row.lastUsedAt === null ? null : getCompatibleTime(row.lastUsedAt)
})

const PDS_APP_PASSWORD_SUMMARY_COLUMNS = [
  'id',
  'did',
  'name',
  'privileged',
  'createdAt',
  'lastUsedAt'
] as const

const toSession = (row: Selectable<PdsSessions>): PdsSession => ({
  id: row.id,
  did: row.did,
  appPasswordId: row.appPasswordId,
  currentRefreshJti: row.currentRefreshJti,
  createdAt: getCompatibleTime(row.createdAt),
  refreshedAt:
    row.refreshedAt === null ? null : getCompatibleTime(row.refreshedAt),
  expiresAt: getCompatibleTime(row.expiresAt)
})

export const createPdsAppPassword = async (
  db: Db,
  params: CreatePdsAppPasswordParams
): Promise<PdsAppPasswordSummary> => {
  const row = await db
    .insertInto('pds_app_passwords')
    .values({ ...params, createdAt: new Date() })
    .returning(PDS_APP_PASSWORD_SUMMARY_COLUMNS)
    .executeTakeFirstOrThrow()
  return toAppPasswordSummary(row)
}

export const countPdsAppPasswords = async (
  db: Db,
  { did }: { did: string }
): Promise<number> => {
  const row = await db
    .selectFrom('pds_app_passwords')
    .select((eb) => eb.fn.countAll<number | string>().as('count'))
    .where('did', '=', did)
    .executeTakeFirst()
  return Number(row?.count ?? 0)
}

export const listPdsAppPasswords = async (
  db: Db,
  { did }: { did: string }
): Promise<PdsAppPasswordSummary[]> => {
  const rows = await db
    .selectFrom('pds_app_passwords')
    .select(PDS_APP_PASSWORD_SUMMARY_COLUMNS)
    .where('did', '=', did)
    .orderBy('createdAt', 'asc')
    .orderBy('name', 'asc')
    .execute()
  return rows.map(toAppPasswordSummary)
}

export const getPdsAppPassword = async (
  db: Db,
  { did, id }: { did: string; id: string }
): Promise<PdsAppPasswordSummary | null> => {
  const row = await db
    .selectFrom('pds_app_passwords')
    .select(PDS_APP_PASSWORD_SUMMARY_COLUMNS)
    .where('did', '=', did)
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? toAppPasswordSummary(row) : null
}

export const listPdsAppPasswordsByPrefix = async (
  db: Db,
  { did, prefix }: { did: string; prefix: string }
): Promise<PdsAppPassword[]> => {
  const rows = await db
    .selectFrom('pds_app_passwords')
    .selectAll()
    .where('did', '=', did)
    .where('prefix', '=', prefix)
    .orderBy('createdAt', 'asc')
    .orderBy('id', 'asc')
    .execute()
  return rows.map((row) => ({
    ...toAppPasswordSummary(row),
    prefix: row.prefix,
    passwordHash: row.passwordHash
  }))
}

export const deletePdsSessionsByAppPassword = async (
  db: Db,
  { appPasswordId }: { appPasswordId: string }
): Promise<number> => {
  const result = await db
    .deleteFrom('pds_sessions')
    .where('appPasswordId', '=', appPasswordId)
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

export const deletePdsAppPassword = async (
  db: Db,
  { did, name }: { did: string; name: string }
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const row = await trx
      .deleteFrom('pds_app_passwords')
      .where('did', '=', did)
      .where('name', '=', name)
      .returning('id')
      .executeTakeFirst()
    if (!row) return false
    await deletePdsSessionsByAppPassword(trx, { appPasswordId: row.id })
    return true
  })

export const updatePdsAppPasswordLastUsed = async (
  db: Db,
  { id, lastUsedAt }: { id: string; lastUsedAt?: Date | number }
): Promise<void> => {
  await db
    .updateTable('pds_app_passwords')
    .set({ lastUsedAt: toDate(lastUsedAt) })
    .where('id', '=', id)
    .execute()
}

/** The most sessions one app password keeps; signing in again drops the oldest. */
export const MAX_PDS_SESSIONS_PER_APP_PASSWORD = 100

export const createPdsSession = async (
  db: Db,
  {
    id,
    did,
    appPasswordId,
    currentRefreshJti,
    expiresAt
  }: CreatePdsSessionParams
): Promise<PdsSession> =>
  inTransaction(db, async (trx) => {
    const row = await trx
      .insertInto('pds_sessions')
      .values({
        id,
        did,
        appPasswordId,
        currentRefreshJti,
        createdAt: new Date(),
        expiresAt: toDate(expiresAt)
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    const sessions = await trx
      .selectFrom('pds_sessions')
      .select('id')
      .where('appPasswordId', '=', appPasswordId)
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'desc')
      .execute()
    // The new session always stays; the oldest of the rest go past the cap.
    const overflow = sessions
      .map((session) => session.id)
      .filter((sessionId) => sessionId !== id)
      .slice(MAX_PDS_SESSIONS_PER_APP_PASSWORD - 1)
    if (overflow.length > 0) {
      await trx.deleteFrom('pds_sessions').where('id', 'in', overflow).execute()
    }
    return toSession(row)
  })

export const getPdsSession = async (
  db: Db,
  { id }: { id: string }
): Promise<PdsSession | null> => {
  const row = await db
    .selectFrom('pds_sessions')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? toSession(row) : null
}

/**
 * The most replaced refresh tokens one session keeps; a rotation drops the
 * oldest past it. Apps refresh about every 2 hours, so only a refresh loop
 * ever reaches it.
 */
export const MAX_PDS_REPLACED_REFRESH_TOKENS_PER_SESSION = 32

export const rotatePdsSessionRefresh = async (
  db: Db,
  {
    id,
    expectedJti,
    nextJti,
    graceExpiresAt,
    expiresAt
  }: RotatePdsSessionRefreshParams
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const now = new Date()
    // The old slot as this rotation found it, to keep below: the previous
    // release may have rotated into it alone during a rolling deploy.
    const slot = await trx
      .selectFrom('pds_sessions')
      .select(['previousRefreshJti', 'previousRefreshGraceExpiresAt'])
      .where('id', '=', id)
      .where('currentRefreshJti', '=', expectedJti)
      .executeTakeFirst()
    const result = await trx
      .updateTable('pds_sessions')
      .set({
        currentRefreshJti: nextJti,
        // shortcut: still written so the previous release, which reads only
        // this slot, does not end sessions while a deploy rolls out; drop
        // with the columns in a later release.
        previousRefreshJti: expectedJti,
        previousRefreshGraceExpiresAt: toDate(graceExpiresAt),
        refreshedAt: now,
        expiresAt: toDate(expiresAt)
      })
      .where('id', '=', id)
      .where('currentRefreshJti', '=', expectedJti)
      .executeTakeFirst()
    if (Number(result.numUpdatedRows) === 0) return false
    if (slot?.previousRefreshJti && slot.previousRefreshGraceExpiresAt) {
      // Only a rotation fills the slot, and it made `expectedJti` current, so
      // `expectedJti` is the token that replaced the slot's.
      await trx
        .insertInto('pds_session_refresh_tokens')
        .values({
          jti: slot.previousRefreshJti,
          sessionId: id,
          nextJti: expectedJti,
          graceExpiresAt: toDate(
            getCompatibleTime(slot.previousRefreshGraceExpiresAt)
          ),
          createdAt: now
        })
        .onConflict((oc) => oc.column('jti').doNothing())
        .execute()
    }
    await trx
      .insertInto('pds_session_refresh_tokens')
      .values({
        jti: expectedJti,
        sessionId: id,
        nextJti,
        graceExpiresAt: toDate(graceExpiresAt),
        createdAt: now
      })
      .execute()
    // Tidy the session's replaced tokens past their grace, and past the cap.
    const kept = await trx
      .selectFrom('pds_session_refresh_tokens')
      .select(['jti', 'graceExpiresAt'])
      .where('sessionId', '=', id)
      .orderBy('graceExpiresAt', 'desc')
      .orderBy('jti', 'desc')
      .execute()
    const stale = kept
      .filter(
        (row, index) =>
          index >= MAX_PDS_REPLACED_REFRESH_TOKENS_PER_SESSION ||
          getCompatibleTime(row.graceExpiresAt) < now.getTime()
      )
      .map((row) => row.jti)
    if (stale.length > 0) {
      await trx
        .deleteFrom('pds_session_refresh_tokens')
        .where('jti', 'in', stale)
        .execute()
    }
    return true
  })

export const getPdsReplacedRefreshToken = async (
  db: Db,
  { sessionId, jti }: { sessionId: string; jti: string }
): Promise<PdsReplacedRefreshToken | null> => {
  const row = await db
    .selectFrom('pds_session_refresh_tokens')
    .select(['jti', 'sessionId', 'nextJti', 'graceExpiresAt'])
    .where('jti', '=', jti)
    .where('sessionId', '=', sessionId)
    .executeTakeFirst()
  if (row) {
    return {
      jti: row.jti,
      sessionId: row.sessionId,
      nextJti: row.nextJti,
      graceExpiresAt: getCompatibleTime(row.graceExpiresAt)
    }
  }
  // shortcut: the previous release rotates into the old single slot only, so
  // during a rolling deploy its replaced token is found there; drop with the
  // columns in a later release.
  const legacy = await db
    .selectFrom('pds_sessions')
    .select(['currentRefreshJti', 'previousRefreshGraceExpiresAt'])
    .where('id', '=', sessionId)
    .where('previousRefreshJti', '=', jti)
    .executeTakeFirst()
  return legacy && legacy.previousRefreshGraceExpiresAt !== null
    ? {
        jti,
        sessionId,
        nextJti: legacy.currentRefreshJti,
        graceExpiresAt: getCompatibleTime(legacy.previousRefreshGraceExpiresAt)
      }
    : null
}

export const deletePdsSession = async (
  db: Db,
  { id, did }: { id: string; did: string }
): Promise<boolean> => {
  const result = await db
    .deleteFrom('pds_sessions')
    .where('id', '=', id)
    .where('did', '=', did)
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}

export const deletePdsCredentialsForDid = async (
  db: Db,
  {
    did,
    includeAppPasswords = false
  }: { did: string; includeAppPasswords?: boolean }
): Promise<void> => {
  await db.deleteFrom('pds_sessions').where('did', '=', did).execute()
  // Approvals first: a code exchange takes that row's lock before it adds a
  // session (createApprovedPdsOAuthSession), so none lands after this.
  await db
    .deleteFrom('pds_oauth_authorized_clients')
    .where('did', '=', did)
    .execute()
  await db.deleteFrom('pds_oauth_sessions').where('did', '=', did).execute()
  await db.deleteFrom('pds_oauth_requests').where('did', '=', did).execute()
  if (includeAppPasswords) {
    await db.deleteFrom('pds_app_passwords').where('did', '=', did).execute()
  }
}

export const deleteExpiredPdsSessions = async (
  db: Db,
  { before }: { before: Date | number }
): Promise<number> => {
  const result = await db
    .deleteFrom('pds_sessions')
    .where('expiresAt', '<', timestampValue(before))
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

const toOAuthClientAuth = (value: unknown): PdsOAuthClientAuth =>
  value as PdsOAuthClientAuth

const toOAuthRequest = (
  row: Selectable<PdsOauthRequests>
): PdsOAuthRequest => ({
  id: row.id,
  domain: row.domain,
  clientId: row.clientId,
  clientAuth: toOAuthClientAuth(row.clientAuth),
  parameters: (row.parameters ?? {}) as Record<string, unknown>,
  dpopJkt: row.dpopJkt,
  did: row.did,
  codeHash: row.codeHash,
  codeExpiresAt:
    row.codeExpiresAt === null ? null : getCompatibleTime(row.codeExpiresAt),
  expiresAt: getCompatibleTime(row.expiresAt),
  createdAt: getCompatibleTime(row.createdAt)
})

const toOAuthSession = (
  row: Selectable<PdsOauthSessions>
): PdsOAuthSession => ({
  id: row.id,
  did: row.did,
  domain: row.domain,
  clientId: row.clientId,
  clientAuth: toOAuthClientAuth(row.clientAuth),
  scope: row.scope,
  dpopJkt: row.dpopJkt,
  refreshTokenHash: row.refreshTokenHash,
  refreshExpiresAt: getCompatibleTime(row.refreshExpiresAt),
  expiresAt: getCompatibleTime(row.expiresAt),
  createdAt: getCompatibleTime(row.createdAt),
  updatedAt: getCompatibleTime(row.updatedAt),
  lastUsedAt: row.lastUsedAt === null ? null : getCompatibleTime(row.lastUsedAt)
})

export const createPdsOAuthRequest = async (
  db: Db,
  params: CreatePdsOAuthRequestParams
): Promise<PdsOAuthRequest> => {
  const row = await db
    .insertInto('pds_oauth_requests')
    .values({
      id: params.id,
      domain: params.domain,
      clientId: params.clientId,
      clientAuth: JSON.stringify(params.clientAuth),
      parameters: JSON.stringify(params.parameters),
      dpopJkt: params.dpopJkt,
      expiresAt: toDate(params.expiresAt),
      createdAt: new Date()
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  return toOAuthRequest(row)
}

export const getPdsOAuthRequest = async (
  db: Db,
  { id }: { id: string }
): Promise<PdsOAuthRequest | null> => {
  const row = await db
    .selectFrom('pds_oauth_requests')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? toOAuthRequest(row) : null
}

export const authorizePdsOAuthRequest = async (
  db: Db,
  { id, did, codeHash, codeExpiresAt }: AuthorizePdsOAuthRequestParams
): Promise<boolean> => {
  const codeExpiry = timestampValue(codeExpiresAt)
  const result = await db
    .updateTable('pds_oauth_requests')
    .set((eb) => ({
      did,
      codeHash,
      codeExpiresAt: toDate(codeExpiresAt),
      // A claim needs the request alive too, so a consent near the end of the
      // request's life still leaves the code its full lifetime.
      expiresAt: sql<Date>`case when ${eb.ref('expiresAt')} < ${codeExpiry} then ${codeExpiry} else ${eb.ref('expiresAt')} end`
    }))
    .where('id', '=', id)
    // A request is consented once; a second consent must not replace its code.
    .where('did', 'is', null)
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

export const claimPdsOAuthRequest = async (
  db: Db,
  {
    id,
    codeHash,
    clientId,
    domain,
    now
  }: {
    id: string
    codeHash: string
    clientId: string
    domain: string
    now: Date | number
  }
): Promise<PdsOAuthRequest | null> => {
  const row = await db
    .deleteFrom('pds_oauth_requests')
    .where('id', '=', id)
    .where('codeHash', '=', codeHash)
    .where('clientId', '=', clientId)
    .where('domain', '=', domain)
    .where('expiresAt', '>', timestampValue(now))
    .where('codeExpiresAt', '>', timestampValue(now))
    .returningAll()
    .executeTakeFirst()
  return row ? toOAuthRequest(row) : null
}

export const deletePdsOAuthRequest = async (
  db: Db,
  { id }: { id: string }
): Promise<boolean> => {
  const result = await db
    .deleteFrom('pds_oauth_requests')
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}

export const deleteExpiredPdsOAuthRequests = async (
  db: Db,
  { before }: { before: Date | number }
): Promise<number> => {
  const result = await db
    .deleteFrom('pds_oauth_requests')
    .where('expiresAt', '<', timestampValue(before))
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

export const createPdsOAuthSession = async (
  db: Db,
  params: CreatePdsOAuthSessionParams
): Promise<PdsOAuthSession> => {
  const now = new Date()
  const row = await db
    .insertInto('pds_oauth_sessions')
    .values({
      id: params.id,
      did: params.did,
      domain: params.domain,
      clientId: params.clientId,
      clientAuth: JSON.stringify(params.clientAuth),
      scope: params.scope,
      dpopJkt: params.dpopJkt,
      refreshTokenHash: params.refreshTokenHash,
      refreshExpiresAt: toDate(params.refreshExpiresAt),
      expiresAt: toDate(params.expiresAt),
      createdAt: now,
      updatedAt: now
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  return toOAuthSession(row)
}

export const createApprovedPdsOAuthSession = async (
  db: Db,
  { approvedScope, ...params }: CreateApprovedPdsOAuthSessionParams
): Promise<PdsOAuthSession | null> =>
  // Touching the approval row first takes its lock: Sign out deletes that row
  // first too, so either it waits for this session and then deletes it, or
  // this finds the row gone. Without it a session could land after Sign out
  // read the sessions and before it removed the approval.
  inTransaction(db, async (trx) => {
    const approval = await trx
      .updateTable('pds_oauth_authorized_clients')
      .set({ updatedAt: new Date() })
      .where('did', '=', params.did)
      .where('clientId', '=', params.clientId)
      .returning(['scope'])
      .executeTakeFirst()
    if (
      !approval ||
      !oauthScopesCover(
        approval.scope,
        splitOAuthScopes(approvedScope ?? params.scope)
      )
    ) {
      return null
    }
    return createPdsOAuthSession(trx, params)
  })

export const getPdsOAuthSession = async (
  db: Db,
  { id }: { id: string }
): Promise<PdsOAuthSession | null> => {
  const row = await db
    .selectFrom('pds_oauth_sessions')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? toOAuthSession(row) : null
}

export const getPdsOAuthSessionByRefreshTokenHash = async (
  db: Db,
  { refreshTokenHash }: { refreshTokenHash: string }
): Promise<PdsOAuthSession | null> => {
  const row = await db
    .selectFrom('pds_oauth_sessions')
    .selectAll()
    .where('refreshTokenHash', '=', refreshTokenHash)
    .executeTakeFirst()
  return row ? toOAuthSession(row) : null
}

export const rotatePdsOAuthSession = async (
  db: Db,
  {
    id,
    expectedRefreshTokenHash,
    nextRefreshTokenHash,
    refreshExpiresAt,
    lastUsedAt
  }: RotatePdsOAuthSessionParams
): Promise<boolean> => {
  const now = new Date()
  const result = await db
    .updateTable('pds_oauth_sessions')
    .set({
      refreshTokenHash: nextRefreshTokenHash,
      refreshExpiresAt: toDate(refreshExpiresAt),
      updatedAt: now,
      lastUsedAt: toDate(lastUsedAt)
    })
    .where('id', '=', id)
    .where('refreshTokenHash', '=', expectedRefreshTokenHash)
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

export const deletePdsOAuthSession = async (
  db: Db,
  { id }: { id: string }
): Promise<boolean> => {
  const result = await db
    .deleteFrom('pds_oauth_sessions')
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}

export const deleteExpiredPdsOAuthSessions = async (
  db: Db,
  { before }: { before: Date | number }
): Promise<number> => {
  const cutoff = timestampValue(before)
  // A session whose refresh token lapsed can never get another access token.
  const result = await db
    .deleteFrom('pds_oauth_sessions')
    .where((eb) =>
      eb.or([eb('expiresAt', '<', cutoff), eb('refreshExpiresAt', '<', cutoff)])
    )
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

export const getPdsOAuthAuthorizedClient = async (
  db: Db,
  { did, clientId }: { did: string; clientId: string }
): Promise<PdsOAuthAuthorizedClient | null> => {
  const row = await db
    .selectFrom('pds_oauth_authorized_clients')
    .selectAll()
    .where('did', '=', did)
    .where('clientId', '=', clientId)
    .executeTakeFirst()
  return row
    ? {
        did: row.did,
        clientId: row.clientId,
        scope: row.scope,
        createdAt: getCompatibleTime(row.createdAt),
        updatedAt: getCompatibleTime(row.updatedAt)
      }
    : null
}

export const upsertPdsOAuthAuthorizedClient = async (
  db: Db,
  { did, clientId, scope }: { did: string; clientId: string; scope: string }
): Promise<void> => {
  const now = new Date()
  await db
    .insertInto('pds_oauth_authorized_clients')
    .values({ did, clientId, scope, createdAt: now, updatedAt: now })
    .onConflict((oc) =>
      oc.columns(['did', 'clientId']).doUpdateSet({ scope, updatedAt: now })
    )
    .execute()
}

export const listPdsOAuthAuthorizedClients = async (
  db: Db,
  { did }: { did: string }
): Promise<PdsOAuthAuthorizedClient[]> => {
  const rows = await db
    .selectFrom('pds_oauth_authorized_clients')
    .selectAll()
    .where('did', '=', did)
    .orderBy('createdAt', 'desc')
    .execute()
  return rows.map((row) => ({
    did: row.did,
    clientId: row.clientId,
    scope: row.scope,
    createdAt: getCompatibleTime(row.createdAt),
    updatedAt: getCompatibleTime(row.updatedAt)
  }))
}

export const deletePdsOAuthAuthorizedClient = async (
  db: Db,
  { did, clientId }: { did: string; clientId: string }
): Promise<void> => {
  // One transaction: the approval, every session and any answered request
  // whose code has not been exchanged yet go together, so a code issued just
  // before Sign out cannot start a new session after it.
  // The approval goes first: its row lock orders this against a code exchange
  // (createApprovedPdsOAuthSession), so no session lands after the delete.
  await inTransaction(db, async (trx) => {
    await trx
      .deleteFrom('pds_oauth_authorized_clients')
      .where('did', '=', did)
      .where('clientId', '=', clientId)
      .execute()
    await trx
      .deleteFrom('pds_oauth_sessions')
      .where('did', '=', did)
      .where('clientId', '=', clientId)
      .execute()
    await trx
      .deleteFrom('pds_oauth_requests')
      .where('did', '=', did)
      .where('clientId', '=', clientId)
      .execute()
  })
}

export const pdsQueries = {
  createPdsRepo,
  getPdsRepo,
  getPdsRepoByHandle,
  getPdsPendingAccount,
  getPdsPendingAccountByHandle,
  createPdsPendingAccount,
  deletePdsPendingAccount,
  getPdsRepoSigningKey,
  getPdsRepoKemKey,
  setPdsRepoKemKey,
  publishPdsRepoKemKey,
  listPdsRepos,
  listDeletedPdsReposBefore,
  updatePdsRepoHead,
  updatePdsRepoIdentity,
  updatePdsRepoStatus,
  getPdsPreferences,
  putPdsPreferences,
  putPdsBlocks,
  getPdsBlocks,
  getPdsBlockSizes,
  getPdsBlocksByRev,
  listPdsBlocks,
  upsertPdsRecord,
  deletePdsRecord,
  getPdsRecord,
  listPdsRecords,
  listPdsRecordsSinceRev,
  listPdsCollections,
  appendPdsEvent,
  listPdsEvents,
  getPdsEventSeqBounds,
  deletePdsEventsBefore,
  createPdsBlob,
  getPdsBlob,
  listPdsBlobs,
  listPdsBlobStorageKeys,
  deletePdsBlob,
  getPdsBlobUsage,
  listStalePdsBlobs,
  refreshPdsBlobCreatedAt,
  putPdsRecordBlobs,
  deletePdsRecordBlobs,
  getPdsRecordBlobs,
  putPdsRecordBacklinks,
  deletePdsRecordBacklinks,
  findPdsBacklinkRecords,
  countPdsBlobReferences,
  countPdsRepoContents,
  initializePdsRepo,
  commitPdsRepoWrite,
  deletePdsRepoData,
  deletePdsRepoContent,
  createPdsAppPassword,
  countPdsAppPasswords,
  listPdsAppPasswords,
  getPdsAppPassword,
  listPdsAppPasswordsByPrefix,
  deletePdsAppPassword,
  updatePdsAppPasswordLastUsed,
  createPdsSession,
  getPdsSession,
  rotatePdsSessionRefresh,
  getPdsReplacedRefreshToken,
  deletePdsSession,
  deletePdsSessionsByAppPassword,
  deleteExpiredPdsSessions,
  createPdsOAuthRequest,
  getPdsOAuthRequest,
  authorizePdsOAuthRequest,
  claimPdsOAuthRequest,
  deletePdsOAuthRequest,
  deleteExpiredPdsOAuthRequests,
  createPdsOAuthSession,
  createApprovedPdsOAuthSession,
  getPdsOAuthSession,
  getPdsOAuthSessionByRefreshTokenHash,
  rotatePdsOAuthSession,
  deletePdsOAuthSession,
  deleteExpiredPdsOAuthSessions,
  getPdsOAuthAuthorizedClient,
  upsertPdsOAuthAuthorizedClient,
  listPdsOAuthAuthorizedClients,
  deletePdsOAuthAuthorizedClient,
  ...pdsSpaceQueries
}
