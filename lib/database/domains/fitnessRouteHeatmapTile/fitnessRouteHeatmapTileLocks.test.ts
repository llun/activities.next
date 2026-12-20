import { sql } from 'kysely'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  createActor,
  fence,
  pauseAfterStatement,
  tile
} from '@/lib/database/testing/fitnessRouteHeatmapTileTestHelpers'
import { FULL_MAP_PYRAMID_VARIANT } from '@/lib/types/database/fitnessRouteHeatmapTile'

// The row locks the route heatmap pyramid writes rely on, raced on two real
// PostgreSQL connections. Each test stops one operation inside its
// transaction, right after the last statement of that transaction (the clear
// in the last test stops after its pyramid DELETE), starts the other, waits
// until PostgreSQL reports that one waiting on a lock (polling
// pg_stat_activity; no sleep stands in for it), then lets the first finish and
// checks the outcome the comments in
// lib/database/domains/fitnessRouteHeatmapTile/ promise. If the second
// operation finishes instead of waiting, the lock was not there and the test
// fails at once. SQLite serialises every write on its one connection, so
// there is nothing to race there.

const testDb = createTestDatabase()
const { database } = testDb
const db = () => testDb.db

const PYRAMIDS = 'fitness_route_heatmap_pyramids'

const isStatement =
  (verb: 'select' | 'insert' | 'update' | 'delete') => (sql: string) =>
    sql.trimStart().toLowerCase().startsWith(verb) && sql.includes(PYRAMIDS)

const TILES = 'fitness_route_heatmap_tiles'

// A statement on the tile table. Each lock-holder except the clear in the last
// test (stopped after its pyramid DELETE, the statement that takes the row
// lock) is stopped after the LAST statement of its transaction, so the lock
// must cover every write the comment says it protects: a lock taken by an
// earlier statement but released before this one (a transaction split in two,
// a write moved out of it) lets the waiter through and fails the wait.
const isTileStatement = (verb: 'insert' | 'delete') => (sql: string) =>
  sql.trimStart().toLowerCase().startsWith(verb) && sql.includes(TILES)

// The `n`th statement `matches` accepts from here on.
const nth = (matches: (sql: string) => boolean, n: number) => {
  let seen = 0
  return (sql: string) => matches(sql) && (seen += 1) === n
}

// The first DELETE of any table.
const anyDelete = (sql: string) =>
  sql.trimStart().toLowerCase().startsWith('delete')

// Runs `operation` without awaiting it, recording when it settles, so a test
// can tell an operation that waited for a lock from one that never needed to.
const start = <T>(operation: () => Promise<T>) => {
  const state = { settled: false }
  const outcome = operation().then(
    (value) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error })
  )
  void outcome.finally(() => {
    state.settled = true
  })
  return {
    state,
    result: async () => {
      const { value, error } = await outcome
      if (error !== undefined) throw error
      return value as T
    }
  }
}

// Resolves once a backend of this database waits on a lock, and fails as soon
// as `waiter` settles instead, or after five seconds.
const waitForLockWait = async (waiter: { state: { settled: boolean } }) => {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    if (waiter.state.settled) {
      throw new Error('the operation finished without waiting for a row lock')
    }
    const { rows } = await sql<{ waiting: number }>`
      select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'
    `.execute(testDb.db)
    if (rows[0].waiting > 0) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('no backend ever waited for a row lock')
}

const YEAR_VARIANT = 'yearly:2024:'

// Fails rather than hangs when `operation` waits on a lock it should not need.
const withoutWaiting = async <T>(operation: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('the operation waited for a lock')),
          5_000
        )
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

const STALE_MS = 120_000
const claimParams = (
  actorId: string,
  variantKey: string = FULL_MAP_PYRAMID_VARIANT
) => ({
  actorId,
  variantKey,
  requestedAt: Date.now(),
  staleBefore: Date.now() - STALE_MS
})

// Moves the build's last heartbeat back past the staleness window, so a claim
// reading it decides to take it over.
const goQuiet = (actorId: string) =>
  db()
    .updateTable('fitness_route_heatmap_pyramids')
    .set({ updatedAt: new Date(Date.now() - 10 * STALE_MS) })
    .where('actorId', '=', actorId)
    .execute()

// A build that was claimed and has since gone quiet.
const staleBuild = async (actorId: string) => {
  const claim = await database.claimFitnessRouteHeatmapPyramidBuild(
    claimParams(actorId)
  )
  expect(claim.claimed).toBe(true)
  await goQuiet(actorId)
  return claim.pyramid
}

const pyramidRow = (actorId: string) =>
  db()
    .selectFrom('fitness_route_heatmap_pyramids')
    .selectAll()
    .where('actorId', '=', actorId)
    .executeTakeFirst()

const tileKeys = async (actorId: string) =>
  (
    await db()
      .selectFrom('fitness_route_heatmap_tiles')
      .select('tileKey')
      .where('actorId', '=', actorId)
      .execute()
  )
    .map(({ tileKey }) => tileKey)
    .sort()

describe.runIf(testDb.backend === 'pg')(
  'route heatmap pyramid row locks',
  () => {
    beforeAll(async () => {
      await testDb.prepare()
      await database.migrate()
    })

    afterAll(async () => {
      await database.destroy()
    })

    // upsertFitnessRouteHeatmapTiles: "a concurrent claim's compare-and-swap
    // blocks here instead of landing between the ownership check and the tile
    // writes".
    it('makes a claim wait for a tile flush, which then heartbeats the build out of its reach', async () => {
      const actorId = await createActor(database)
      const build = await staleBuild(actorId)

      const claimRead = pauseAfterStatement(isStatement('select'))
      const claim = start(() =>
        database.claimFitnessRouteHeatmapPyramidBuild(claimParams(actorId))
      )
      await claimRead.reached

      const guard = pauseAfterStatement(isTileStatement('insert'))
      const flush = start(() =>
        database.upsertFitnessRouteHeatmapTiles({
          actorId,
          ...fence(build),
          version: build.version,
          tiles: [tile('5:1:1'), tile('5:1:2')]
        })
      )
      await guard.reached

      claimRead.release()
      await waitForLockWait(claim)
      guard.release()

      expect(await flush.result()).toBe(true)
      expect(await claim.result()).toMatchObject({
        claimed: false,
        reason: 'build-in-progress'
      })
      expect(await pyramidRow(actorId)).toMatchObject({
        id: build.id,
        claimSeq: build.claimSeq,
        version: build.version
      })
      expect(await tileKeys(actorId)).toEqual(['5:1:1', '5:1:2'])
    })

    // deleteStaleFitnessRouteHeatmapTiles: "the row lock that serialises this
    // sweep against a concurrent claim or clear".
    it('makes a claim wait for the stale-tile sweep', async () => {
      const actorId = await createActor(database)
      const build = await staleBuild(actorId)
      await database.upsertFitnessRouteHeatmapTiles({
        actorId,
        ...fence(build),
        version: build.version - 1,
        tiles: [tile('5:2:1')]
      })
      await database.upsertFitnessRouteHeatmapTiles({
        actorId,
        ...fence(build),
        version: build.version,
        tiles: [tile('5:2:2')]
      })
      await goQuiet(actorId)

      const claimRead = pauseAfterStatement(isStatement('select'))
      const claim = start(() =>
        database.claimFitnessRouteHeatmapPyramidBuild(claimParams(actorId))
      )
      await claimRead.reached

      const guard = pauseAfterStatement(isTileStatement('delete'))
      const sweep = start(() =>
        database.deleteStaleFitnessRouteHeatmapTiles({
          actorId,
          ...fence(build),
          beforeVersion: build.version
        })
      )
      await guard.reached

      claimRead.release()
      await waitForLockWait(claim)
      guard.release()

      expect(await sweep.result()).toBe(1)
      expect(await claim.result()).toMatchObject({
        claimed: false,
        reason: 'build-in-progress'
      })
      expect(await pyramidRow(actorId)).toMatchObject({
        claimSeq: build.claimSeq
      })
      expect(await tileKeys(actorId)).toEqual(['5:2:2'])
    })

    // deleteFitnessRouteHeatmapPyramidAndTilesForActor: the row lock the
    // delete holds makes a claim on that row wait for the clear, and the claim
    // then starts a new row. An actor that never built has no row to lock and
    // no tiles, so a claim racing that clear has nothing to wait for.
    it('makes a claim wait for the clear, then build on a new row', async () => {
      const actorId = await createActor(database)
      const previous = await staleBuild(actorId)
      await database.upsertFitnessRouteHeatmapTiles({
        actorId,
        ...fence(previous),
        version: previous.version,
        tiles: [tile('5:3:1')]
      })

      const cleared = pauseAfterStatement(isTileStatement('delete'))
      const clear = start(() =>
        database.deleteFitnessRouteHeatmapPyramidAndTilesForActor({ actorId })
      )
      await cleared.reached

      const claim = start(() =>
        database.claimFitnessRouteHeatmapPyramidBuild(claimParams(actorId))
      )
      await waitForLockWait(claim)
      cleared.release()

      expect(await clear.result()).toBe(1)
      const claimed = await claim.result()
      expect(claimed).toMatchObject({
        claimed: true,
        resumed: false,
        pyramid: { version: 1, claimSeq: 1 }
      })
      expect(claimed.pyramid.id).not.toBe(previous.id)

      expect(
        await database.upsertFitnessRouteHeatmapTiles({
          actorId,
          ...fence(claimed.pyramid),
          version: claimed.pyramid.version,
          tiles: [tile('5:3:2')]
        })
      ).toBe(true)
      expect(
        await database.upsertFitnessRouteHeatmapTiles({
          actorId,
          ...fence(previous),
          version: previous.version,
          tiles: [tile('5:3:3')]
        })
      ).toBe(false)
      expect(await pyramidRow(actorId)).toMatchObject({
        id: claimed.pyramid.id,
        status: 'generating',
        claimSeq: 1
      })
      expect(await tileKeys(actorId)).toEqual(['5:3:2'])
    })

    // claimFitnessRouteHeatmapPyramidBuild: "A successful CAS holds the row's
    // write lock for the rest of the transaction, so the read above is this
    // pass's own write and the row it names cannot have been deleted or
    // replaced underneath it."
    it('makes a clear wait for a claim between its compare-and-swap and its read', async () => {
      const actorId = await createActor(database)
      const previous = await staleBuild(actorId)

      const swapped = pauseAfterStatement(nth(isStatement('select'), 2))
      const claim = start(() =>
        database.claimFitnessRouteHeatmapPyramidBuild(claimParams(actorId))
      )
      await swapped.reached

      const clear = start(() =>
        database.deleteFitnessRouteHeatmapPyramidAndTilesForActor({ actorId })
      )
      await waitForLockWait(clear)
      swapped.release()

      expect(await claim.result()).toMatchObject({
        claimed: true,
        resumed: false,
        pyramid: {
          id: previous.id,
          status: 'generating',
          version: previous.version + 1,
          claimSeq: previous.claimSeq + 1
        }
      })
      expect(await clear.result()).toBe(0)
      expect(await pyramidRow(actorId)).toBeUndefined()
    })

    // claimFitnessRouteHeatmapPyramidBuild: "two workers reclaiming the same
    // abandoned build" must not both be told they own it.
    it('gives two claims that both read an abandoned build one winner', async () => {
      const actorId = await createActor(database)
      const previous = await staleBuild(actorId)

      const loserRead = pauseAfterStatement(isStatement('select'))
      const loser = start(() =>
        database.claimFitnessRouteHeatmapPyramidBuild(claimParams(actorId))
      )
      await loserRead.reached

      const winnerSwap = pauseAfterStatement(nth(isStatement('select'), 2))
      const winner = start(() =>
        database.claimFitnessRouteHeatmapPyramidBuild(claimParams(actorId))
      )
      await winnerSwap.reached

      loserRead.release()
      await waitForLockWait(loser)
      winnerSwap.release()

      expect(await winner.result()).toMatchObject({
        claimed: true,
        pyramid: { claimSeq: previous.claimSeq + 1 }
      })
      expect(await loser.result()).toMatchObject({
        claimed: false,
        reason: 'build-in-progress',
        pyramid: { claimSeq: previous.claimSeq + 1 }
      })
      expect(await pyramidRow(actorId)).toMatchObject({
        claimSeq: previous.claimSeq + 1,
        version: previous.version + 1
      })
    })

    // deleteFitnessRouteHeatmapPyramidAndTilesForActor: "Deleting the pyramid
    // row is what fences a build already running ... and holding that row's
    // lock for the rest of the transaction is what stops a claim landing
    // between this and the tile delete below".
    it('makes a tile flush wait for a clear, which then refuses it', async () => {
      const actorId = await createActor(database)
      const build = await staleBuild(actorId)
      await database.upsertFitnessRouteHeatmapTiles({
        actorId,
        ...fence(build),
        version: build.version,
        tiles: [tile('5:4:1')]
      })

      const cleared = pauseAfterStatement(anyDelete)
      const clear = start(() =>
        database.deleteFitnessRouteHeatmapPyramidAndTilesForActor({ actorId })
      )
      await cleared.reached

      const flush = start(() =>
        database.upsertFitnessRouteHeatmapTiles({
          actorId,
          ...fence(build),
          version: build.version,
          tiles: [tile('5:4:2')]
        })
      )
      await waitForLockWait(flush)
      cleared.release()

      expect(await clear.result()).toBe(1)
      expect(await flush.result()).toBe(false)
      expect(await pyramidRow(actorId)).toBeUndefined()
      expect(await tileKeys(actorId)).toEqual([])
    })

    // Each variant is its own row, so its locks are its own: a build of one
    // never waits on the other, and a clear deletes only the rows it saw.
    it('lets a claim on one variant through while a flush holds the other', async () => {
      const actorId = await createActor(database)
      const full = await staleBuild(actorId)

      const flushed = pauseAfterStatement(isTileStatement('insert'))
      const flush = start(() =>
        database.upsertFitnessRouteHeatmapTiles({
          actorId,
          ...fence(full),
          version: full.version,
          tiles: [tile('5:5:1')]
        })
      )
      await flushed.reached

      const claim = await withoutWaiting(
        database.claimFitnessRouteHeatmapPyramidBuild(
          claimParams(actorId, YEAR_VARIANT)
        )
      )
      flushed.release()

      expect(claim).toMatchObject({
        claimed: true,
        pyramid: { variantKey: YEAR_VARIANT, claimSeq: 1 }
      })
      expect(await flush.result()).toBe(true)
    })

    it('leaves the tiles of a variant first claimed after the clear deleted the rows', async () => {
      const actorId = await createActor(database)
      const full = await staleBuild(actorId)
      await database.upsertFitnessRouteHeatmapTiles({
        actorId,
        ...fence(full),
        version: full.version,
        tiles: [tile('5:6:1')]
      })

      const cleared = pauseAfterStatement(anyDelete)
      const clear = start(() =>
        database.deleteFitnessRouteHeatmapPyramidAndTilesForActor({ actorId })
      )
      await cleared.reached

      const year = await withoutWaiting(
        database.claimFitnessRouteHeatmapPyramidBuild(
          claimParams(actorId, YEAR_VARIANT)
        )
      )
      if (!year.claimed) throw new Error('expected the year to be claimed')
      expect(
        await withoutWaiting(
          database.upsertFitnessRouteHeatmapTiles({
            actorId,
            ...fence(year.pyramid),
            version: year.pyramid.version,
            tiles: [tile('5:6:1')]
          })
        )
      ).toBe(true)
      cleared.release()

      expect(await clear.result()).toBe(1)
      expect(await tileKeys(actorId)).toEqual(['5:6:1'])
      expect(
        await database.getFitnessRouteHeatmapPyramid({
          actorId,
          variantKey: YEAR_VARIANT
        })
      ).toMatchObject({ id: year.pyramid.id })
      expect(
        await database.getFitnessRouteHeatmapPyramid({
          actorId,
          variantKey: FULL_MAP_PYRAMID_VARIANT
        })
      ).toBeNull()
    })
  }
)
