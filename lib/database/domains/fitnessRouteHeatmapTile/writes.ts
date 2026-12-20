import type {
  EvictFitnessRouteHeatmapVariantPyramidsParams,
  TouchFitnessRouteHeatmapPyramidOpenedParams,
  UpdateFitnessRouteHeatmapPyramidParams,
  UpsertFitnessRouteHeatmapTilesParams
} from '@/lib/database/domains/fitnessRouteHeatmapTile/types'
import { type Db, inTransaction } from '@/lib/database/kysely'
import { timestampValue } from '@/lib/database/kysely/dialect'
import { insertInChunks } from '@/lib/database/kysely/inList'
import { FULL_MAP_PYRAMID_VARIANT } from '@/lib/types/database/fitnessRouteHeatmapTile'

// The route heatmap pyramid writes other than the claim (./claim.ts). The
// progress write and the opened-at touch are one statement each; the tile
// upsert, the stale-tile sweep, the eviction and the delete of an actor's
// pyramids each run their ownership check or row lock and their writes in one
// transaction.

// How often opening a map may write its `lastOpenedAt`: every view would
// otherwise be a write, and eviction only needs the order.
const OPENED_AT_RESOLUTION_MS = 60 * 60 * 1000

export const updateFitnessRouteHeatmapPyramid = async (
  db: Db,
  {
    actorId,
    pyramidId,
    claimSeq,
    status,
    error,
    cursor,
    totalCount,
    scannedCount,
    activityCount,
    tileCount,
    pointCount,
    completedAt
  }: UpdateFitnessRouteHeatmapPyramidParams
): Promise<boolean> => {
  const result = await db
    .updateTable('fitness_route_heatmap_pyramids')
    .set({
      updatedAt: new Date(),
      ...(status !== undefined ? { status } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(totalCount !== undefined ? { totalCount } : {}),
      ...(scannedCount !== undefined ? { scannedCount } : {}),
      ...(activityCount !== undefined ? { activityCount } : {}),
      ...(tileCount !== undefined ? { tileCount } : {}),
      ...(pointCount !== undefined ? { pointCount } : {}),
      ...(completedAt !== undefined
        ? { completedAt: completedAt === null ? null : new Date(completedAt) }
        : {}),
      ...(cursor !== undefined
        ? {
            cursorCreatedAt:
              cursor === null ? null : new Date(cursor.createdAt),
            cursorId: cursor === null ? null : cursor.id
          }
        : {})
    })
    .where('actorId', '=', actorId)
    .where('id', '=', pyramidId)
    .where('claimSeq', '=', claimSeq)
    .executeTakeFirst()

  return Number(result.numUpdatedRows) > 0
}

export const upsertFitnessRouteHeatmapTiles = async (
  db: Db,
  {
    actorId,
    pyramidId,
    claimSeq,
    version,
    tiles,
    progress
  }: UpsertFitnessRouteHeatmapTilesParams
): Promise<boolean> => {
  const currentTime = new Date()
  const rows = tiles.map((tile) => ({
    actorId,
    pyramidId,
    tileKey: tile.tileKey,
    z: tile.z,
    x: tile.x,
    y: tile.y,
    version,
    segments: tile.segments,
    pointCount: tile.pointCount,
    createdAt: currentTime,
    updatedAt: currentTime
  }))

  return inTransaction(db, async (trx) => {
    // Guarded heartbeat, and the fence. An UPDATE rather than a SELECT
    // because it takes the pyramid row's write lock for the rest of the
    // transaction, so a concurrent claim's compare-and-swap blocks here
    // instead of landing between the ownership check and the tile writes.
    const stillOwned = await trx
      .updateTable('fitness_route_heatmap_pyramids')
      .set({
        updatedAt: currentTime,
        ...(progress
          ? {
              scannedCount: progress.scannedCount,
              ...(progress.activityCount !== undefined
                ? { activityCount: progress.activityCount }
                : {}),
              ...(progress.totalCount !== undefined
                ? { totalCount: progress.totalCount }
                : {}),
              ...(progress.cursor
                ? {
                    cursorCreatedAt: new Date(progress.cursor.createdAt),
                    cursorId: progress.cursor.id
                  }
                : {})
            }
          : {})
      })
      .where('actorId', '=', actorId)
      .where('id', '=', pyramidId)
      .where('claimSeq', '=', claimSeq)
      .executeTakeFirst()

    if (Number(stillOwned.numUpdatedRows) === 0) return false
    if (rows.length === 0) return true

    await insertInChunks(trx, rows, (chunk) =>
      trx
        .insertInto('fitness_route_heatmap_tiles')
        .values(chunk)
        .onConflict((oc) =>
          oc.columns(['pyramidId', 'tileKey']).doUpdateSet((eb) => ({
            version: eb.ref('excluded.version'),
            segments: eb.ref('excluded.segments'),
            pointCount: eb.ref('excluded.pointCount'),
            updatedAt: eb.ref('excluded.updatedAt')
          }))
        )
        .execute()
    )

    return true
  })
}

export const deleteStaleFitnessRouteHeatmapTiles = async (
  db: Db,
  {
    actorId,
    pyramidId,
    claimSeq,
    beforeVersion
  }: {
    actorId: string
    pyramidId: string
    claimSeq: number
    beforeVersion: number
  }
): Promise<number> =>
  inTransaction(db, async (trx) => {
    // The guarded UPDATE first, exactly as the tile upsert does it: it is
    // both the ownership check and the row lock that serialises this sweep
    // against a concurrent claim or clear, instead of leaving a window
    // between checking and deleting.
    const stillOwned = await trx
      .updateTable('fitness_route_heatmap_pyramids')
      .set({ updatedAt: new Date() })
      .where('actorId', '=', actorId)
      .where('id', '=', pyramidId)
      .where('claimSeq', '=', claimSeq)
      .executeTakeFirst()

    if (Number(stillOwned.numUpdatedRows) === 0) return 0

    const deletedTiles = await trx
      .deleteFrom('fitness_route_heatmap_tiles')
      .where('pyramidId', '=', pyramidId)
      .where('version', '<', beforeVersion)
      .executeTakeFirst()
    return Number(deletedTiles.numDeletedRows)
  })

export const deleteFitnessRouteHeatmapPyramidAndTilesForActor = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<number> =>
  inTransaction(db, async (trx) => {
    // Rows first, and the tiles only by the ids of the rows deleted here.
    //
    // Deleting a pyramid row is what fences a build already running on it —
    // the token every tile write is checked against goes with it — and the
    // row lock the delete holds for the rest of the transaction stops that
    // build's next flush (a guarded UPDATE of the same row) from landing
    // before the tiles go; it then finds no row and writes nothing.
    //
    // A row this delete never saw — a variant whose first claim created it a
    // moment later — is a build that started after the clear, so its tiles
    // are not this clear's to delete. Scoping the tile delete to the deleted
    // ids is what leaves them alone, which is also why no row has to be
    // created first just to have something to lock: tiles always belong to a
    // row, and a row that did not exist has no tiles here.
    const deletedPyramids = await trx
      .deleteFrom('fitness_route_heatmap_pyramids')
      .where('actorId', '=', actorId)
      .returning('id')
      .execute()
    const pyramidIds = deletedPyramids.map((row) => row.id)
    if (pyramidIds.length === 0) return 0

    const deletedTiles = await trx
      .deleteFrom('fitness_route_heatmap_tiles')
      .where('pyramidId', 'in', pyramidIds)
      .executeTakeFirst()
    return Number(deletedTiles.numDeletedRows)
  })

export const deleteFitnessRouteHeatmapVariantPyramids = async (
  db: Db,
  {
    actorId,
    variantKeys,
    staleBefore,
    completedBefore
  }: {
    actorId: string
    variantKeys: string[]
    staleBefore: number
    completedBefore: number
  }
): Promise<number> => {
  // Never the full map, whatever the caller passed: it is the one pyramid
  // every map falls back to, and only a clear removes it.
  const keys = variantKeys.filter((key) => key !== FULL_MAP_PYRAMID_VARIANT)
  if (keys.length === 0) return 0
  // As the clear does, for the reasons given there: rows first, holding their
  // locks, and then only the tiles of the rows deleted here. Unlike the clear
  // it leaves a build that still heartbeats, as eviction does, and one that
  // completed after `completedBefore`: the caller decided from a read taken
  // then, and a build since means the scope has activities again.
  return inTransaction(db, async (trx) => {
    const deletedPyramids = await trx
      .deleteFrom('fitness_route_heatmap_pyramids')
      .where('actorId', '=', actorId)
      .where('variantKey', 'in', keys)
      .where((eb) =>
        eb.or([
          eb('status', '<>', 'generating'),
          eb('updatedAt', '<', timestampValue(staleBefore))
        ])
      )
      .where((eb) =>
        eb.or([
          eb('completedAt', 'is', null),
          eb('completedAt', '<', timestampValue(completedBefore))
        ])
      )
      .returning('id')
      .execute()
    const pyramidIds = deletedPyramids.map((row) => row.id)
    if (pyramidIds.length === 0) return 0

    await trx
      .deleteFrom('fitness_route_heatmap_tiles')
      .where('pyramidId', 'in', pyramidIds)
      .execute()
    return pyramidIds.length
  })
}

export const touchFitnessRouteHeatmapPyramidOpened = async (
  db: Db,
  { actorId, variantKey, openedAt }: TouchFitnessRouteHeatmapPyramidOpenedParams
): Promise<boolean> => {
  // Only `lastOpenedAt`. `updatedAt` is the build's heartbeat, so touching it
  // here would make an abandoned build look alive to every claimant for as
  // long as the owner kept the page open; `status` and `claimSeq` are the
  // build's own.
  const result = await db
    .updateTable('fitness_route_heatmap_pyramids')
    .set({ lastOpenedAt: new Date(openedAt) })
    .where('actorId', '=', actorId)
    .where('variantKey', '=', variantKey)
    .where((eb) =>
      eb.or([
        eb('lastOpenedAt', 'is', null),
        eb(
          'lastOpenedAt',
          '<',
          timestampValue(openedAt - OPENED_AT_RESOLUTION_MS)
        )
      ])
    )
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

export const evictFitnessRouteHeatmapVariantPyramids = async (
  db: Db,
  {
    actorId,
    keep,
    protectPyramidId,
    staleBefore
  }: EvictFitnessRouteHeatmapVariantPyramidsParams
): Promise<number> => {
  const variants = await db
    .selectFrom('fitness_route_heatmap_pyramids')
    .select(['id', 'claimSeq', 'status', 'lastOpenedAt', 'completedAt'])
    .where('actorId', '=', actorId)
    .where('variantKey', '<>', FULL_MAP_PYRAMID_VARIANT)
    .where('id', '<>', protectPyramidId)
    .execute()

  // The protected row is the build that just completed, so it counts as the
  // newest; the others keep their places by when they were last opened, else
  // built. A row with neither (a build never finished, or a rebuild in
  // progress, failed or abandoned — a claim clears `completedAt`) ranks
  // oldest, however recently it was created: it serves nothing, so it must
  // not push out a map the owner actually has. Sorted here rather than in
  // SQL: an actor has a handful of rows, and the timestamps read as numbers
  // on both backends.
  const lastUsed = (row: (typeof variants)[number]) =>
    Number(row.lastOpenedAt ?? row.completedAt ?? 0)
  const candidates = variants
    .sort((a, b) => lastUsed(b) - lastUsed(a) || a.id.localeCompare(b.id))
    .slice(Math.max(keep - 1, 0))

  let evicted = 0
  for (const candidate of candidates) {
    // One transaction per row, deleting the row and then its tiles, as the
    // clear does. The row delete is a compare-and-swap like a claim's: it
    // re-asserts everything the ranking and the liveness check read, and
    // refuses a build that is still running, so a write racing it has exactly
    // one winner either way. A claim moves the token; a build completing moves
    // `status` but not the token, so without the status check a build read as
    // abandoned that finished in the window would be deleted as soon as it was
    // done; the owner opening the map moves `lastOpenedAt`. Each leaves this
    // matching nothing. A claim that comes after finds no row and starts a new
    // one with a new id.
    const deleted = await inTransaction(db, async (trx) => {
      const removed = await trx
        .deleteFrom('fitness_route_heatmap_pyramids')
        .where('id', '=', candidate.id)
        .where('actorId', '=', actorId)
        .where('claimSeq', '=', Number(candidate.claimSeq))
        .where('status', '=', candidate.status)
        .where((eb) =>
          candidate.lastOpenedAt === null ||
          candidate.lastOpenedAt === undefined
            ? eb('lastOpenedAt', 'is', null)
            : // Below the next millisecond rather than equal: PostgreSQL keeps
              // microseconds the read rounded away, and a touch moves it by an
              // hour at least.
              eb(
                'lastOpenedAt',
                '<',
                timestampValue(Number(candidate.lastOpenedAt) + 1)
              )
        )
        .where((eb) =>
          eb.or([
            eb('status', '<>', 'generating'),
            eb('updatedAt', '<', timestampValue(staleBefore))
          ])
        )
        .executeTakeFirst()
      if (Number(removed.numDeletedRows) === 0) return false

      await trx
        .deleteFrom('fitness_route_heatmap_tiles')
        .where('pyramidId', '=', candidate.id)
        .execute()
      return true
    })
    if (deleted) evicted += 1
  }
  return evicted
}

export const fitnessRouteHeatmapTileWrites = {
  deleteFitnessRouteHeatmapVariantPyramids,
  touchFitnessRouteHeatmapPyramidOpened,
  evictFitnessRouteHeatmapVariantPyramids,
  updateFitnessRouteHeatmapPyramid,
  upsertFitnessRouteHeatmapTiles,
  deleteStaleFitnessRouteHeatmapTiles,
  deleteFitnessRouteHeatmapPyramidAndTilesForActor
}
