import { SqliteAdapter, sql } from 'kysely'
import { createHash } from 'node:crypto'

import { type Db, inTransaction } from '@/lib/database/kysely'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'
import { BLUESKY_PROFILE_PREFIX, isBlueskyId } from '@/lib/utils/blueskyId'

// A read-only picture of every hosted Bluesky identity and every outside link,
// for checking that the ownership migration (and its `down`) changed only who
// owns each one: `scripts/maintenance/hostedBlueskyIdentitySnapshot.ts` prints
// it before and after a deploy, and the migration's upgrade test compares it.
// Everything that must not change is a value or a digest; `ownership` (and a
// Bluesky actor's `publicId` when the migration created the row) is what may.

type Rows = { count: number; digest: string }

const digestRows = (rows: unknown[]): Rows => {
  const lines = rows.map((row) => JSON.stringify(row)).sort()
  return {
    count: lines.length,
    digest: createHash('sha256').update(lines.join('\n')).digest('hex')
  }
}

const sha256 = (value: string | null) =>
  value === null ? null : createHash('sha256').update(value).digest('hex')

const time = (value: unknown) =>
  value === null || value === undefined
    ? null
    : getCompatibleTime(value as number | string | Date)

const PDS_TABLES = [
  'pds_blocks',
  'pds_records',
  'pds_events',
  'pds_blobs',
  'pds_record_blobs',
  'pds_preferences',
  'pds_app_passwords',
  'pds_sessions'
] as const

const ownedRows = async (db: Db, actorId: string | null) => ({
  follows: digestRows(
    actorId
      ? await db
          .selectFrom('bluesky_follows')
          .select(['targetActorId', 'uri'])
          .where('actorId', '=', actorId)
          .execute()
      : []
  ),
  interactions: digestRows(
    actorId
      ? await db
          .selectFrom('bluesky_interactions')
          .select(['statusId', 'kind', 'uri'])
          .where('actorId', '=', actorId)
          .execute()
      : []
  )
})

const accountRowOf = (row: {
  handle: string
  pdsUrl: string
  authType: string
  domainHandle: unknown
  instanceHandle: string | null
  crosspostByDefault: unknown
  notificationsSeenAt: unknown
  lastSyncedAt: unknown
  syncError: string | null
}) => ({
  handle: row.handle,
  pdsUrl: row.pdsUrl,
  authType: row.authType,
  domainHandle: Boolean(row.domainHandle),
  instanceHandle: row.instanceHandle,
  crosspostByDefault: Boolean(row.crosspostByDefault),
  notificationsSeenAt: time(row.notificationsSeenAt),
  lastSyncedAt: time(row.lastSyncedAt),
  syncError: row.syncError
})

const publicIdOf = async (db: Db, id: string | null) =>
  id
    ? ((
        await db
          .selectFrom('actors')
          .select('publicId')
          .where('id', '=', id)
          .executeTakeFirst()
      )?.publicId ?? null)
    : null

const collect = async (db: Db) => {
  const merges = new Map(
    (
      await db
        .selectFrom('bluesky_profile_merges')
        .select(['apActorId', 'blueskyActorId'])
        .execute()
    ).map((merge) => [merge.blueskyActorId, merge.apActorId])
  )
  const repos: Record<string, unknown> = {}
  const repoRows = await db
    .selectFrom('pds_repos')
    .select([
      'did',
      'actorId',
      'domain',
      'handle',
      'status',
      'rootCid',
      'rev',
      'signingKey',
      'signingKeyDid',
      'recoveryKeyDid',
      'plcOperation'
    ])
    .orderBy('did')
    .execute()
  for (const repo of repoRows) {
    const mergedWith = merges.get(repo.actorId) ?? null
    const ownership =
      repo.status === 'deleted'
        ? 'tombstone'
        : mergedWith
          ? 'bluesky'
          : isBlueskyId(repo.actorId)
            ? 'bluesky-unmerged'
            : 'profile'
    const profileId =
      mergedWith ?? (ownership === 'profile' ? repo.actorId : null)
    const accountRow = await db
      .selectFrom('bluesky_accounts')
      .selectAll()
      .where('did', '=', repo.did)
      .executeTakeFirst()
    const rowsOwner =
      accountRow?.actorId ?? (ownership === 'tombstone' ? null : repo.actorId)
    const pds: Record<string, number> = {}
    for (const table of PDS_TABLES) {
      const row = await db
        .selectFrom(table)
        .select(sql<number>`count(*)`.as('count'))
        .where('did', '=', repo.did)
        .executeTakeFirst()
      pds[table] = Number(row?.count ?? 0)
    }
    const maxSeq = await db
      .selectFrom('pds_events')
      .select(sql<number | null>`max(${sql.ref('seq')})`.as('seq'))
      .where('did', '=', repo.did)
      .executeTakeFirst()
    repos[repo.did] = {
      ownership,
      profileId,
      profilePublicId: await publicIdOf(db, profileId),
      blueskyActorPublicId: await publicIdOf(
        db,
        `${BLUESKY_PROFILE_PREFIX}${repo.did}`
      ),
      repo: {
        domain: repo.domain,
        handle: repo.handle,
        status: repo.status,
        rootCid: repo.rootCid,
        rev: repo.rev,
        signingKeyDid: repo.signingKeyDid,
        recoveryKeyDid: repo.recoveryKeyDid,
        signingKeySha256: sha256(repo.signingKey),
        plcOperationSha256: sha256(repo.plcOperation)
      },
      pds: {
        ...pds,
        maxEventSeq: maxSeq?.seq == null ? null : Number(maxSeq.seq)
      },
      account: accountRow ? accountRowOf(accountRow) : null,
      ...(await ownedRows(db, rowsOwner)),
      crossposts: digestRows(
        profileId
          ? await db
              .selectFrom('bluesky_crossposts')
              .select(['statusId', 'uri', 'cid', 'state', 'attemptId', 'did'])
              .where('actorId', '=', profileId)
              .execute()
          : []
      ),
      home: digestRows(
        profileId
          ? await db
              .selectFrom('timelines')
              .select(['id', 'timeline', 'statusId'])
              .where('actorId', '=', profileId)
              .execute()
          : []
      ),
      notifications: digestRows(
        profileId
          ? (
              await db
                .selectFrom('notifications')
                .select(['id', 'isRead', 'readAt'])
                .where('actorId', '=', profileId)
                .execute()
            ).map((row) => ({
              id: row.id,
              isRead: Boolean(row.isRead),
              readAt: time(row.readAt)
            }))
          : []
      )
    }
  }

  const outsideLinks: Record<string, unknown> = {}
  const links = await db
    .selectFrom('bluesky_accounts')
    .selectAll()
    .where('authType', '!=', 'hosted')
    .orderBy('did')
    .execute()
  for (const link of links) {
    outsideLinks[link.did] = {
      actorId: link.actorId,
      account: accountRowOf(link),
      ...(await ownedRows(db, link.actorId))
    }
  }
  return { repos, outsideLinks }
}

export type HostedBlueskyIdentitySnapshot = Awaited<ReturnType<typeof collect>>

/**
 * Reads the snapshot in a read-only transaction: `SET TRANSACTION READ ONLY`
 * on PostgreSQL and `PRAGMA query_only` on SQLite, so a write fails rather
 * than lands. Needs the root instance, not an open transaction.
 */
export const readHostedBlueskyIdentitySnapshot = (
  db: Db
): Promise<HostedBlueskyIdentitySnapshot> => inReadOnlyTransaction(db, collect)

export const inReadOnlyTransaction = <T>(
  db: Db,
  read: (trx: Db) => Promise<T>
): Promise<T> => {
  if (!(db.getExecutor().adapter instanceof SqliteAdapter)) {
    return inTransaction(db, read, { accessMode: 'read only' })
  }
  return inTransaction(db, async (trx) => {
    await sql`pragma query_only = 1`.execute(trx)
    try {
      return await read(trx)
    } finally {
      await sql`pragma query_only = 0`.execute(trx)
    }
  })
}

/** Sorted-key, indented JSON, so two snapshots diff line by line. */
export const formatHostedBlueskyIdentitySnapshot = (value: unknown): string =>
  JSON.stringify(
    value,
    (_key, item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(
            Object.entries(item).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0
            )
          )
        : item,
    2
  )
