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
import { sql } from 'kysely'

import { lockBlueskyRecord } from '@/lib/database/domains/bluesky/queries'
import type { BlueskyPostPair } from '@/lib/database/domains/bluesky/types'
import { blueskyOwnerIdOf } from '@/lib/database/domains/blueskyAccount/owner'
import { getPdsRecord } from '@/lib/database/domains/pds/queries'
import { deleteStatusesWithoutReplies } from '@/lib/database/domains/status/deletion'
import { type Db, inTransaction } from '@/lib/database/kysely'
import {
  chunkArray,
  getWhereInBatchSize,
  insertInChunks,
  selectInChunks
} from '@/lib/database/kysely/inList'
import { PUBLIC_ACTIVITY_RECIPIENTS } from '@/lib/database/kysely/visibility/potentiallyReadable'
import {
  blueskyActorId,
  blueskyPostWebUrl,
  parseAtUri
} from '@/lib/services/bluesky/records'
import { getActorMentionPathSegment } from '@/lib/utils/getActorMentionPathSegment'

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

const insertTombstones = (db: Db, uris: string[]) =>
  insertInChunks(
    db,
    uris.map((uri) => ({ uri })),
    (chunk) =>
      db
        .insertInto('bluesky_record_tombstones')
        .values(chunk)
        .onConflict((oc) => oc.column('uri').doNothing())
        .execute()
  )

export type BlueskyPairLink =
  | {
      blueskyCopy: { url: string; statusId: string | null; path: string | null }
    }
  | { fediverseCopy: { statusId: string; url: string; path: string | null } }

/**
 * The other half of every grouped pair among `statusIds`, keyed by the given
 * id: the fediverse post gets its Bluesky copy, the copy its fediverse post.
 * `path` is the other half's page here (`/@user@domain/<publicId>`), null
 * while it has no public id or (for the copy) is not stored yet.
 *
 * Without a viewer only the copy's bsky.app `url` is given: a signed-out
 * visitor cannot open Bluesky posts here, so neither the copy's id nor its
 * page is shown, and no copy needs a link back. The link back is given only
 * while the fediverse post is still stored and public (only a public post is
 * cross-posted, and narrowing it removes the copy).
 */
export const getBlueskyPairLinks = async (
  db: Db,
  statusIds: string[],
  { signedIn }: { signedIn: boolean }
): Promise<Map<string, BlueskyPairLink>> => {
  const links = new Map<string, BlueskyPairLink>()
  if (statusIds.length === 0) return links
  const asked = new Set(statusIds)
  const pairs = await getBlueskyPostPairs(db, { statusIds })
  if (pairs.length === 0) return links
  if (!signedIn) {
    for (const pair of pairs) {
      const url = blueskyPostWebUrl(pair.uri)
      if (asked.has(pair.apStatusId) && url) {
        links.set(pair.apStatusId, {
          blueskyCopy: { url, statusId: null, path: null }
        })
      }
    }
    return links
  }
  const otherIds = pairs.flatMap((pair) => [
    pair.apStatusId,
    ...(pair.blueskyStatusId ? [pair.blueskyStatusId] : [])
  ])
  const [pageRows, publicRows] = await Promise.all([
    selectInChunks(db, otherIds, (chunk) =>
      db
        .selectFrom('statuses')
        .innerJoin('actors', 'actors.id', 'statuses.actorId')
        .select([
          'statuses.id',
          'statuses.publicId',
          'statuses.url',
          'actors.username',
          'actors.domain'
        ])
        .where('statuses.id', 'in', chunk)
        .execute()
    ),
    selectInChunks(
      db,
      pairs.map((pair) => pair.apStatusId),
      (chunk) =>
        db
          .selectFrom('recipients')
          .select('statusId')
          .where('statusId', 'in', chunk)
          .where('type', '=', 'to')
          .where('actorId', 'in', PUBLIC_ACTIVITY_RECIPIENTS)
          .execute(),
      PUBLIC_ACTIVITY_RECIPIENTS.length + 1
    )
  ])
  const pages = new Map(pageRows.map((row) => [row.id, row]))
  const publicIds = new Set(publicRows.map((row) => row.statusId))
  const pathOf = (statusId: string | null) => {
    const row = statusId ? pages.get(statusId) : undefined
    return row?.publicId && row.username && row.domain
      ? `/${getActorMentionPathSegment({ username: row.username, domain: row.domain })}/${row.publicId}`
      : null
  }
  for (const pair of pairs) {
    const url = blueskyPostWebUrl(pair.uri)
    if (asked.has(pair.apStatusId) && url) {
      links.set(pair.apStatusId, {
        blueskyCopy: {
          url,
          statusId: pair.blueskyStatusId,
          path: pathOf(pair.blueskyStatusId)
        }
      })
    }
    const post = pages.get(pair.apStatusId)
    if (
      pair.blueskyStatusId &&
      asked.has(pair.blueskyStatusId) &&
      post &&
      publicIds.has(pair.apStatusId)
    ) {
      links.set(pair.blueskyStatusId, {
        fediverseCopy: {
          statusId: pair.apStatusId,
          // The post's own id is its URL when the row has no separate one.
          url: post.url ?? pair.apStatusId,
          path: pathOf(pair.apStatusId)
        }
      })
    }
  }
  return links
}

export const deleteBlueskyNativeCopy = async (
  db: Db,
  { uri }: { uri: string }
): Promise<boolean> => {
  // Its own step: a failing status delete below must not take it back, so a
  // stale AppView answer is refused while the delete is retried.
  await insertTombstones(db, [uri])
  return inTransaction(db, async (trx) => {
    await lockBlueskyRecord(trx, uri)
    const record = await trx
      .selectFrom('bluesky_records')
      .leftJoin('statuses', (join) =>
        join
          .onRef('statuses.id', '=', 'bluesky_records.statusId')
          .on('statuses.network', '=', 'bluesky')
      )
      .select(['bluesky_records.statusId', 'statuses.actorId'])
      .where('bluesky_records.uri', '=', uri)
      .executeTakeFirst()
    if (!record) return false
    // A row with no author is not a stored copy this server wrote.
    if (!record.actorId) return false
    await trx.deleteFrom('bluesky_records').where('uri', '=', uri).execute()
    // Only the copy itself: the author's stored replies below it are posts
    // of their own.
    return (
      (await deleteStatusesWithoutReplies(trx, {
        statusIds: [record.statusId]
      })) > 0
    )
  })
}

/**
 * Removes the stored copies of `uris`, tombstoned, in bulk: the tombstones
 * first, then the record rows and the statuses set-based (only each copy's own
 * status, as in deleteBlueskyNativeCopy; one with no author is left).
 * shortcut: no per-URI lock here (one per post would overrun PostgreSQL's
 * lock table, and a purge holding row locks could deadlock with a sync). A
 * store racing it is refused by its in-transaction tombstone check only once
 * the tombstones are committed: called alone, that is right after their own
 * step; inside a caller's transaction (the actor purge), only when that whole
 * transaction commits, so until then a racing store can still keep its copy.
 */
export const deleteBlueskyNativeCopiesByUris = async (
  db: Db,
  { uris }: { uris: string[] }
): Promise<void> => {
  const unique = [...new Set(uris)]
  if (unique.length === 0) return
  await insertTombstones(db, unique)
  await inTransaction(db, async (trx) => {
    const statusIds: string[] = []
    // Each chunk binds `'bluesky'` beside its uris.
    for (const chunk of chunkArray(unique, getWhereInBatchSize(trx, 1))) {
      const rows = await trx
        .selectFrom('bluesky_records')
        .innerJoin('statuses', 'statuses.id', 'bluesky_records.statusId')
        .select(['bluesky_records.uri', 'bluesky_records.statusId'])
        .where('bluesky_records.uri', 'in', chunk)
        .where('statuses.network', '=', 'bluesky')
        .where('statuses.actorId', 'is not', null)
        .execute()
      if (rows.length === 0) continue
      await trx
        .deleteFrom('bluesky_records')
        .where(
          'uri',
          'in',
          rows.map((row) => row.uri)
        )
        .execute()
      statusIds.push(...rows.map((row) => row.statusId))
    }
    await deleteStatusesWithoutReplies(trx, { statusIds })
  })
}

/** Removes the stored copy of every post of a hosted DID, in bulk. */
export const deleteBlueskyNativeCopiesOfDid = async (
  db: Db,
  { did }: { did: string }
): Promise<void> => {
  const rows = await db
    .selectFrom('bluesky_records')
    .innerJoin('statuses', 'statuses.id', 'bluesky_records.statusId')
    .select('bluesky_records.uri')
    .where('statuses.actorId', '=', blueskyActorId(did))
    .where('statuses.network', '=', 'bluesky')
    .execute()
  await deleteBlueskyNativeCopiesByUris(db, {
    uris: rows.map((row) => row.uri)
  })
}

/**
 * Brings the stored copy of a post in a repo hosted here in line with the repo
 * as it is now, whatever write asked: a record still there is no longer
 * tombstoned and its cid is returned; a record gone loses its copy, tombstoned,
 * and null is returned. Read and change run under the URI's lock, so of two
 * racing calls the later one reads the later repo state and wins. Unlike
 * deleteBlueskyNativeCopy alone, a failed delete takes its tombstone back too.
 */
export const alignBlueskyCopyWithRepo = async (
  db: Db,
  { uri }: { uri: string }
): Promise<string | null> => {
  const at = parseAtUri(uri)
  if (!at) return null
  return inTransaction(db, async (trx) => {
    await lockBlueskyRecord(trx, uri)
    const record = await getPdsRecord(trx, at)
    if (!record) {
      await deleteBlueskyNativeCopy(trx, { uri })
      return null
    }
    await trx
      .deleteFrom('bluesky_record_tombstones')
      .where('uri', '=', uri)
      .execute()
    return record.cid
  })
}

// The URIs of `posts` whose copy is stored under another cid than the given
// one: the record was rewritten after its copy was stored.
export const getStaleBlueskyPostUris = async (
  db: Db,
  { posts }: { posts: { uri: string; cid: string }[] }
): Promise<string[]> => {
  const current = new Map(posts.map((post) => [post.uri, post.cid]))
  const stale: string[] = []
  for (const chunk of chunkArray(
    [...current.keys()],
    getWhereInBatchSize(db)
  )) {
    const rows = await db
      .selectFrom('bluesky_records')
      .innerJoin('statuses', 'statuses.id', 'bluesky_records.statusId')
      .select(['bluesky_records.uri', 'bluesky_records.cid'])
      .where('bluesky_records.uri', 'in', chunk)
      .execute()
    for (const row of rows) {
      if (row.cid !== current.get(row.uri)) stale.push(row.uri)
    }
  }
  return stale
}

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

// The URIs of an actor's posted cross-posts to `did`, newest first. A limit
// below 1 reads nothing.
export const getPostedBlueskyCrosspostUris = async (
  db: Db,
  { actorId, did, limit }: { actorId: string; did: string; limit?: number }
): Promise<string[]> => {
  if (limit !== undefined && !(limit >= 1)) return []
  const prefix = `at://${did}/`
  const query = db
    .selectFrom('bluesky_crossposts')
    .select('uri')
    .where('actorId', '=', actorId)
    .where('state', '=', 'posted')
    .where('uri', 'is not', null)
    // Exact prefix (a LIKE pattern would read `_` and `%` in a DID).
    .where(
      sql<string>`substr(${sql.ref('uri')}, 1, ${prefix.length})`,
      '=',
      prefix
    )
    .orderBy('createdAt', 'desc')
    .orderBy('statusId', 'desc')
  const rows = await (
    limit === undefined ? query : query.limit(Math.floor(limit))
  ).execute()
  return rows.flatMap((row) => (row.uri ? [row.uri] : []))
}

export const blueskyNativeCopyQueries = {
  getBlueskyPostPairs,
  deleteBlueskyNativeCopy,
  deleteBlueskyNativeCopiesOfDid,
  alignBlueskyCopyWithRepo,
  getStaleBlueskyPostUris,
  getUnstoredBlueskyPostUris,
  getPostedBlueskyCrosspostUris
}
