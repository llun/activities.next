// Stored Bluesky posts nothing here uses are pruned once they are old: posted
// before the cutoff and not stored or met again since (the record's createdAt,
// which upsertBlueskyPost moves forward when a load meets the post again)
// (lib/services/bluesky/prune.ts): a pruned post is fetched from Bluesky again
// when someone opens it. A post is kept while anything here points at it: it
// is the post of a linked or hosted account, or someone here liked, saved,
// boosted, reacted to, pinned, quoted (a stored Bluesky quote of it counts too,
// until that quote is pruned) or muted it, it is in a notification or
// an open report, a reply to it is still being written, or it is in a thread
// that someone here (a local profile or a linked/hosted Bluesky account)
// posted in.
import { sql } from 'kysely'

import { deleteStatusesWithoutReplies } from '@/lib/database/domains/status/deletion'
import { type Db, inTransaction } from '@/lib/database/kysely'
import {
  epochMilliseconds,
  timestampValue
} from '@/lib/database/kysely/dialect'
import {
  chunkArray,
  getWhereInBatchSize,
  selectInChunks
} from '@/lib/database/kysely/inList'
import { isLocalActor } from '@/lib/database/kysely/visibility/localActor'
import { StatusType } from '@/lib/types/domain/status'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'

// Reply levels walked up to a thread's root and down from it. A thread
// deeper than this is kept whole rather than judged on part of it.
const MAX_THREAD_DEPTH = 100

export type PrunableBlueskyPostCursor = { storedAt: number; statusId: string }

// The actor ids of every linked or hosted Bluesky account here.
const readOwnBlueskyActorIds = async (db: Db): Promise<string[]> =>
  (await db.selectFrom('bluesky_accounts').select('did').execute()).map(
    (row) => `${BLUESKY_PROFILE_PREFIX}${row.did}`
  )

// The actor ids of every linked or hosted Bluesky account, as a subquery, so
// the list costs no bound values however long it is.
const ownBlueskyActorIdsQuery = (db: Db) =>
  db
    .selectFrom('bluesky_accounts')
    .select(
      sql<string>`${sql.lit(BLUESKY_PROFILE_PREFIX)} || ${sql.ref('bluesky_accounts.did')}`.as(
        'actorId'
      )
    )

// Stored Bluesky posts that nothing points at directly (everything but the
// thread rule and open reports), posted and last stored or seen before
// `before`.
// When the record was stored, as epoch ms: the column may hold its
// CURRENT_TIMESTAMP default (see epochMilliseconds).
const storedAt = (db: Db) => epochMilliseconds(db, 'bluesky_records.createdAt')

const unreferencedBlueskyPosts = (db: Db, before: number) =>
  db
    .selectFrom('bluesky_records')
    .innerJoin('statuses', 'statuses.id', 'bluesky_records.statusId')
    .select([
      'bluesky_records.statusId as statusId',
      storedAt(db).as('storedAt')
    ])
    .where('statuses.network', '=', 'bluesky')
    .where('statuses.type', '=', StatusType.enum.Note)
    .where(storedAt(db), '<', before)
    .where('statuses.createdAt', '<', timestampValue(before))
    .where((eb) =>
      eb.and([
        eb('statuses.actorId', 'not in', ownBlueskyActorIdsQuery(db)),
        ...(
          [
            'likes',
            'bookmarks',
            'status_pins',
            'notifications',
            'bluesky_interactions',
            'status_reactions',
            'status_mutes'
          ] as const
        ).map((table) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom(table)
                .select(sql.lit(1).as('one'))
                .whereRef(`${table}.statusId`, '=', 'statuses.id')
            )
          )
        ),
        eb.not(
          eb.exists(
            eb
              .selectFrom('status_quotes')
              .select(sql.lit(1).as('one'))
              .whereRef('status_quotes.quotedStatusId', '=', 'statuses.id')
          )
        ),
        eb.not(
          eb.exists(
            eb
              .selectFrom('bluesky_reply_writes')
              .select(sql.lit(1).as('one'))
              .where((inner) =>
                inner.or([
                  inner(
                    'bluesky_reply_writes.parentStatusId',
                    '=',
                    inner.ref('statuses.id')
                  ),
                  inner(
                    'bluesky_reply_writes.statusId',
                    '=',
                    inner.ref('statuses.id')
                  )
                ])
              )
          )
        ),
        // A boost by someone here; boosts by Bluesky accounts (reposts in a
        // Home) go with the post.
        eb.not(
          eb.exists(
            eb
              .selectFrom('statuses as boost')
              .select(sql.lit(1).as('one'))
              .where('boost.type', '=', StatusType.enum.Announce)
              .whereRef('boost.originalStatusId', '=', 'statuses.id')
              .where((inner) =>
                inner.or([
                  inner('boost.actorId', 'in', ownBlueskyActorIdsQuery(db)),
                  inner(
                    'boost.actorId',
                    'in',
                    inner
                      .selectFrom('actors')
                      .select('actors.id')
                      .where(isLocalActor)
                  )
                ])
              )
          )
        )
      ])
    )

/**
 * Up to `limit` stored Bluesky posts older than `before` that nothing here
 * points at directly, oldest stored first, after `after`. The thread rule is
 * `filterBlueskyPostsOutsideOwnThreads`.
 */
export const getUnreferencedBlueskyPosts = async (
  db: Db,
  {
    before,
    limit,
    after
  }: { before: number; limit: number; after?: PrunableBlueskyPostCursor }
): Promise<PrunableBlueskyPostCursor[]> => {
  let query = unreferencedBlueskyPosts(db, before)
  if (after) {
    query = query.where((eb) =>
      eb.or([
        eb(storedAt(db), '>', after.storedAt),
        eb.and([
          eb(storedAt(db), '=', after.storedAt),
          eb('bluesky_records.statusId', '>', after.statusId)
        ])
      ])
    )
  }
  const rows = await query
    .orderBy(storedAt(db))
    .orderBy('bluesky_records.statusId')
    .limit(limit)
    .execute()
  return rows.map((row) => ({
    statusId: row.statusId,
    storedAt: Number(row.storedAt)
  }))
}

type ThreadRow = { id: string; actorId: string | null; reply: string | null }

/**
 * The ones of `statusIds` that are not in a thread someone here posted in: no
 * status above them up to the thread's root, and none below that root, is by
 * a local profile or a linked or hosted Bluesky account.
 */
export const filterBlueskyPostsOutsideOwnThreads = async (
  db: Db,
  { statusIds }: { statusIds: string[] }
): Promise<string[]> => {
  if (statusIds.length === 0) return []
  const ownBluesky = new Set(await readOwnBlueskyActorIds(db))
  const localCache = new Map<string, boolean>()
  const isOwn = async (rows: ThreadRow[]): Promise<Set<string>> => {
    const unknown = [
      ...new Set(
        rows.flatMap((row): string[] =>
          row.actorId &&
          !row.actorId.startsWith(BLUESKY_PROFILE_PREFIX) &&
          !localCache.has(row.actorId)
            ? [row.actorId]
            : []
        )
      )
    ]
    const local = await selectInChunks(db, unknown, (chunk) =>
      db
        .selectFrom('actors')
        .select('id')
        .where('id', 'in', chunk)
        .where(isLocalActor)
        .execute()
    )
    for (const id of unknown) localCache.set(id, false)
    for (const row of local) if (row.id) localCache.set(row.id, true)
    return new Set(
      rows.flatMap((row) =>
        row.actorId &&
        (ownBluesky.has(row.actorId) || localCache.get(row.actorId))
          ? [row.id]
          : []
      )
    )
  }
  const isOwnPostId = (statusId: string) => {
    const post = statusId.indexOf('/post/')
    return post > 0 && ownBluesky.has(statusId.slice(0, post))
  }
  const readByIds = (ids: string[]) =>
    selectInChunks(db, ids, (chunk) =>
      db
        .selectFrom('statuses')
        .select(['id', 'actorId', 'reply'])
        .where('id', 'in', chunk)
        .execute()
    )
  const readReplies = (ids: string[]) =>
    selectInChunks(db, ids, (chunk) =>
      db
        .selectFrom('statuses')
        .select(['id', 'actorId', 'reply'])
        .where('reply', 'in', chunk)
        .execute()
    )

  // Up: each post's chain of parents to its thread's root (the top stored
  // status). A post with someone here above it is kept.
  const kept = new Set<string>()
  const parentOf = new Map<string, string | null>()
  const ownIds = new Set<string>()
  const load = async (rows: ThreadRow[]) => {
    for (const row of rows) parentOf.set(row.id, row.reply || null)
    for (const id of await isOwn(rows)) ownIds.add(id)
  }
  await load(await readByIds(statusIds))
  const rootOf = new Map<string, string>()
  const at = new Map(
    statusIds.filter((id) => parentOf.has(id)).map((id) => [id, id])
  )
  for (let depth = 0; depth <= MAX_THREAD_DEPTH && at.size > 0; depth++) {
    const parents = [
      ...new Set(
        [...at.values()].flatMap((id) => {
          const parent = parentOf.get(id)
          return parent && !parentOf.has(parent) ? [parent] : []
        })
      )
    ]
    if (parents.length > 0) await load(await readByIds(parents))
    for (const [candidate, node] of [...at]) {
      const parent = parentOf.get(node)
      if (ownIds.has(node)) {
        kept.add(candidate)
        at.delete(candidate)
      } else if (parent && !parentOf.has(parent) && isOwnPostId(parent)) {
        // Not stored, but a post of a linked or hosted account.
        kept.add(candidate)
        at.delete(candidate)
      } else if (!parent || !parentOf.has(parent)) {
        // A parent that is not stored here still roots the thread: replies to
        // it are walked from its id.
        rootOf.set(candidate, parent ?? node)
        at.delete(candidate)
      } else {
        at.set(candidate, parent)
      }
    }
  }
  // Deeper than the walk goes (or a loop of replies): kept.
  for (const candidate of at.keys()) kept.add(candidate)

  // Down: every stored status below each root; one by someone here keeps the
  // whole thread.
  const roots = [...new Set(rootOf.values())]
  const keptRoots = new Set<string>()
  const rootBelow = new Map<string, string>(roots.map((root) => [root, root]))
  let frontier = roots
  for (let depth = 0; frontier.length > 0; depth++) {
    if (depth === MAX_THREAD_DEPTH) {
      for (const id of frontier) keptRoots.add(rootBelow.get(id)!)
      break
    }
    const rows = (await readReplies(frontier)).filter(
      (row) => !rootBelow.has(row.id)
    )
    const own = await isOwn(rows)
    for (const row of rows) {
      const root = rootBelow.get(row.reply!)!
      rootBelow.set(row.id, root)
      if (own.has(row.id)) keptRoots.add(root)
    }
    frontier = rows
      .filter((row) => !keptRoots.has(rootBelow.get(row.id)!))
      .map((row) => row.id)
  }
  return statusIds.filter((id) => {
    if (kept.has(id)) return false
    const root = rootOf.get(id)
    return root !== undefined && !keptRoots.has(root)
  })
}

// The statuses named in reports no moderator has acted on yet, so the posts
// stay for the moderator to read.
const readOpenlyReportedStatusIds = async (db: Db): Promise<Set<string>> => {
  const rows = await db
    .selectFrom('reports')
    .select('statusIds')
    .where('actionTaken', '=', false)
    .execute()
  return new Set(
    rows.flatMap((row) => {
      try {
        const ids: unknown = JSON.parse(row.statusIds)
        return Array.isArray(ids)
          ? ids.filter((id): id is string => typeof id === 'string')
          : []
      } catch {
        return []
      }
    })
  )
}

/**
 * Deletes those of `statusIds` that are still stored Bluesky posts older than
 * `before` that nothing here uses, with their records: every rule, the thread
 * rule and open reports included, is checked again inside the delete. Returns
 * how many were deleted.
 */
export const deleteUnreferencedBlueskyPosts = async (
  db: Db,
  { statusIds, before }: { statusIds: string[]; before: number }
): Promise<number> => {
  if (statusIds.length === 0) return 0
  return inTransaction(db, async (trx) => {
    // The thread rule and open reports first, and the direct-use check last,
    // right before the delete, so a like or save committed meanwhile is seen.
    const reported = await readOpenlyReportedStatusIds(trx)
    const outside = await filterBlueskyPostsOutsideOwnThreads(trx, {
      statusIds: [...new Set(statusIds)].filter(
        (statusId) => !reported.has(statusId)
      )
    })
    const ids = (
      await selectInChunks(trx, outside, (chunk) =>
        unreferencedBlueskyPosts(trx, before)
          .where('bluesky_records.statusId', 'in', chunk)
          .execute()
      )
    ).map((row) => row.statusId)
    if (ids.length === 0) return 0
    const deleted = await deleteStatusesWithoutReplies(trx, {
      statusIds: ids
    })
    for (const chunk of chunkArray(ids, getWhereInBatchSize(trx))) {
      await trx
        .deleteFrom('bluesky_records')
        .where('statusId', 'in', chunk)
        .execute()
    }
    return deleted
  })
}

export const blueskyPruneQueries = {
  getUnreferencedBlueskyPosts,
  filterBlueskyPostsOutsideOwnThreads,
  deleteUnreferencedBlueskyPosts
}
