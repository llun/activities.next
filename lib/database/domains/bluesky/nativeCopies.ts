// A fediverse post P and its Bluesky copy Q are a pair: P's posted
// `bluesky_crossposts` row names the copy's URI, and the `bluesky_records` row
// of that URI names Q. Nothing else links them. Q is an ordinary Bluesky
// status stored from the AppView like any other.
//
// A pair is grouped only while P's author still holds the DID the copy was
// posted to: the hosted or linked `bluesky_accounts` row of P's author's owner
// (blueskyAccount/owner.ts) has that DID. An unlink, a relink to another DID,
// or a split (the merge row removed) ends it, and the two show separately.
//
// A copy removed with its post (or by its owner here) leaves a tombstone, so a
// stale AppView answer cannot store it again (`upsertBlueskyPost` refuses a
// tombstoned URI). Tombstones are never pruned: one small row per removed copy.
// shortcut: no retention sweep, add the table to one if it ever grows large.
import type { BlueskyPostPair } from '@/lib/database/domains/bluesky/types'
import { blueskyOwnerIdOf } from '@/lib/database/domains/blueskyAccount/owner'
import { deleteStatus } from '@/lib/database/domains/status/deletion'
import { type Db, inTransaction } from '@/lib/database/kysely'
import { chunkArray, getWhereInBatchSize } from '@/lib/database/kysely/inList'

export const getBlueskyPostPairs = async (
  db: Db,
  { statusIds }: { statusIds: string[] }
): Promise<BlueskyPostPair[]> => {
  const unique = [...new Set(statusIds)]
  const pairs = new Map<string, BlueskyPostPair>()
  // Each chunk is bound twice (either half of a pair), beside a few literals.
  const size = Math.floor(getWhereInBatchSize(db, 20) / 2)
  for (const chunk of chunkArray(unique, size)) {
    const rows = await db
      .selectFrom('bluesky_crossposts')
      .leftJoin(
        'bluesky_records',
        'bluesky_records.uri',
        'bluesky_crossposts.uri'
      )
      // A record row can outlive its status: then Q is not stored.
      .leftJoin('statuses as copy', 'copy.id', 'bluesky_records.statusId')
      .select([
        'bluesky_crossposts.statusId as apStatusId',
        'bluesky_crossposts.uri as uri',
        'copy.id as blueskyStatusId'
      ])
      .where('bluesky_crossposts.state', '=', 'posted')
      .where('bluesky_crossposts.uri', 'is not', null)
      .where((eb) =>
        eb.or([
          eb('bluesky_crossposts.statusId', 'in', chunk),
          eb(
            'bluesky_crossposts.uri',
            'in',
            eb
              .selectFrom('bluesky_records as asked')
              .select('asked.uri')
              .where('asked.statusId', 'in', chunk)
          )
        ])
      )
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('bluesky_accounts')
            .select('bluesky_accounts.did')
            // A legacy row with no DID matches no account.
            .whereRef('bluesky_accounts.did', '=', 'bluesky_crossposts.did')
            .where(
              'bluesky_accounts.actorId',
              '=',
              blueskyOwnerIdOf(db, eb.ref('bluesky_crossposts.actorId'))
            )
        )
      )
      .execute()
    for (const row of rows) {
      if (!row.uri) continue
      pairs.set(row.apStatusId, {
        apStatusId: row.apStatusId,
        blueskyStatusId: row.blueskyStatusId ?? null,
        uri: row.uri
      })
    }
  }
  return [...pairs.values()]
}

export const deleteBlueskyNativeCopy = async (
  db: Db,
  { uri }: { uri: string }
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    await trx
      .insertInto('bluesky_record_tombstones')
      .values({ uri })
      .onConflict((oc) => oc.column('uri').doNothing())
      .execute()
    const record = await trx
      .deleteFrom('bluesky_records')
      .where('uri', '=', uri)
      .returning('statusId')
      .executeTakeFirst()
    if (!record) return false
    const status = await trx
      .selectFrom('statuses')
      .select('actorId')
      .where('id', '=', record.statusId)
      .where('network', '=', 'bluesky')
      .executeTakeFirst()
    if (!status) return false
    const { deleted } = await deleteStatus(trx, {
      statusId: record.statusId,
      actorId: status.actorId ?? undefined
    })
    return deleted
  })

// `uris`, in order, less those whose status is stored or that are tombstoned.
export const getUnstoredBlueskyPostUris = async (
  db: Db,
  { uris }: { uris: string[] }
): Promise<string[]> => {
  const unique = [...new Set(uris)]
  const known = new Set<string>()
  for (const chunk of chunkArray(unique, getWhereInBatchSize(db))) {
    const stored = await db
      .selectFrom('bluesky_records')
      .innerJoin('statuses', 'statuses.id', 'bluesky_records.statusId')
      .select('bluesky_records.uri')
      .where('bluesky_records.uri', 'in', chunk)
      .execute()
    const tombstoned = await db
      .selectFrom('bluesky_record_tombstones')
      .select('uri')
      .where('uri', 'in', chunk)
      .execute()
    for (const row of [...stored, ...tombstoned]) known.add(row.uri)
  }
  return unique.filter((uri) => !known.has(uri))
}

// The URIs of an actor's posted cross-posts, newest first.
export const getPostedBlueskyCrosspostUris = async (
  db: Db,
  { actorId, limit }: { actorId: string; limit?: number }
): Promise<string[]> => {
  const query = db
    .selectFrom('bluesky_crossposts')
    .select('uri')
    .where('actorId', '=', actorId)
    .where('state', '=', 'posted')
    .where('uri', 'is not', null)
    .orderBy('createdAt', 'desc')
    .orderBy('statusId', 'desc')
  const rows = await (limit ? query.limit(limit) : query).execute()
  return rows.flatMap((row) => (row.uri ? [row.uri] : []))
}

export const blueskyNativeCopyQueries = {
  getBlueskyPostPairs,
  deleteBlueskyNativeCopy,
  getUnstoredBlueskyPostUris,
  getPostedBlueskyCrosspostUris
}
