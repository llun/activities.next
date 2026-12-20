import { getTestDatabaseWithInstance } from '@/lib/database/testUtils'
import {
  claimBuild,
  createActor,
  fence,
  interfereAfterStatement,
  tile
} from '@/lib/database/testing/fitnessRouteHeatmapTileTestHelpers'
import { FULL_MAP_PYRAMID_VARIANT } from '@/lib/types/database/fitnessRouteHeatmapTile'

const HOUR = 60 * 60 * 1000
const STALE_MS = 120_000

describe('route heatmap variant pyramids: opened and evicted', () => {
  const testDb = getTestDatabaseWithInstance(true)
  const { database, prepare } = testDb
  const getDb = () => testDb.db

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  // A pyramid row with one tile, then its timestamps set directly: every
  // mixin write refreshes `updatedAt`, and these tests need it old.
  const seedPyramid = async (
    actorId: string,
    variantKey: string,
    {
      status = 'completed',
      lastOpenedAt = null,
      completedAt = null,
      updatedAt = Date.now() - HOUR
    }: {
      status?: 'completed' | 'generating' | 'failed'
      lastOpenedAt?: number | null
      completedAt?: number | null
      updatedAt?: number
    } = {}
  ) => {
    const build = await claimBuild(database, actorId, variantKey)
    expect(
      await database.upsertFitnessRouteHeatmapTiles({
        actorId,
        ...fence(build),
        version: build.version,
        tiles: [tile('5:1:1')]
      })
    ).toBe(true)
    await getDb()
      .updateTable('fitness_route_heatmap_pyramids')
      .set({
        status,
        lastOpenedAt: lastOpenedAt === null ? null : new Date(lastOpenedAt),
        completedAt: completedAt === null ? null : new Date(completedAt),
        updatedAt: new Date(updatedAt)
      })
      .where('id', '=', build.id)
      .execute()
    return build
  }

  const tileCount = async (pyramidId: string) =>
    (
      await getDb()
        .selectFrom('fitness_route_heatmap_tiles')
        .select('tileKey')
        .where('pyramidId', '=', pyramidId)
        .execute()
    ).length

  // Eviction's read of the candidates: the only pyramid select that asks for
  // `lastOpenedAt`.
  const isVariantRead = (sql: string) =>
    sql.trimStart().toLowerCase().startsWith('select') &&
    sql.includes('fitness_route_heatmap_pyramids') &&
    sql.includes('"lastOpenedAt"')

  const pyramidRow = (id: string) =>
    getDb()
      .selectFrom('fitness_route_heatmap_pyramids')
      .select(['lastOpenedAt', 'updatedAt', 'claimSeq', 'status'])
      .where('id', '=', id)
      .executeTakeFirst()

  describe('getFitnessRouteHeatmapPyramidVariantKeys', () => {
    it("lists the actor's own variant keys, the full map's included", async () => {
      const actorId = await createActor(database)
      const otherActorId = await createActor(database)
      await seedPyramid(actorId, 'yearly:2025:')
      await seedPyramid(actorId, FULL_MAP_PYRAMID_VARIANT)
      await seedPyramid(otherActorId, 'all_time:all:running')

      expect(
        await database.getFitnessRouteHeatmapPyramidVariantKeys({ actorId })
      ).toEqual([FULL_MAP_PYRAMID_VARIANT, 'yearly:2025:'])
    })
  })

  describe('touchFitnessRouteHeatmapPyramidOpened', () => {
    it('writes only lastOpenedAt, and at most once an hour', async () => {
      const actorId = await createActor(database)
      const build = await seedPyramid(actorId, 'yearly:2025:', {
        status: 'generating'
      })
      const before = await pyramidRow(build.id)
      const openedAt = Date.now()

      expect(
        await database.touchFitnessRouteHeatmapPyramidOpened({
          actorId,
          variantKey: 'yearly:2025:',
          openedAt
        })
      ).toBe(true)
      const after = await pyramidRow(build.id)
      expect(Number(after?.lastOpenedAt)).toBe(openedAt)
      // The heartbeat, token and status are the build's own: a view must not
      // make an abandoned build look alive.
      expect(Number(after?.updatedAt)).toBe(Number(before?.updatedAt))
      expect(Number(after?.claimSeq)).toBe(Number(before?.claimSeq))
      expect(after?.status).toBe('generating')

      expect(
        await database.touchFitnessRouteHeatmapPyramidOpened({
          actorId,
          variantKey: 'yearly:2025:',
          openedAt: openedAt + HOUR - 1_000
        })
      ).toBe(false)
      expect(Number((await pyramidRow(build.id))?.lastOpenedAt)).toBe(openedAt)

      expect(
        await database.touchFitnessRouteHeatmapPyramidOpened({
          actorId,
          variantKey: 'yearly:2025:',
          openedAt: openedAt + HOUR + 1_000
        })
      ).toBe(true)
      expect(Number((await pyramidRow(build.id))?.lastOpenedAt)).toBe(
        openedAt + HOUR + 1_000
      )
    })

    it('leaves an abandoned build claimable after a touch', async () => {
      const actorId = await createActor(database)
      const abandoned = await seedPyramid(actorId, 'yearly:2025:', {
        status: 'generating',
        updatedAt: Date.now() - 10 * STALE_MS
      })
      await database.touchFitnessRouteHeatmapPyramidOpened({
        actorId,
        variantKey: 'yearly:2025:',
        openedAt: Date.now()
      })

      const claim = await database.claimFitnessRouteHeatmapPyramidBuild({
        actorId,
        variantKey: 'yearly:2025:',
        requestedAt: Date.now(),
        staleBefore: Date.now() - STALE_MS
      })
      expect(claim).toMatchObject({ claimed: true })
      expect(claim.pyramid.claimSeq).toBe(abandoned.claimSeq + 1)
    })

    it('touches nothing for a variant the actor has no pyramid for', async () => {
      const actorId = await createActor(database)
      const otherActorId = await createActor(database)
      await seedPyramid(otherActorId, 'yearly:2025:')

      expect(
        await database.touchFitnessRouteHeatmapPyramidOpened({
          actorId,
          variantKey: 'yearly:2025:',
          openedAt: Date.now()
        })
      ).toBe(false)
    })
  })

  describe('evictFitnessRouteHeatmapVariantPyramids', () => {
    it('keeps the most recently used variants and the full map, and deletes the rest with their tiles', async () => {
      const actorId = await createActor(database)
      const now = Date.now()
      const full = await seedPyramid(actorId, FULL_MAP_PYRAMID_VARIANT, {
        completedAt: now - 100 * HOUR
      })
      // Opened beats built: the oldest build, opened most recently, stays.
      const openedLately = await seedPyramid(actorId, 'yearly:2023:', {
        completedAt: now - 90 * HOUR,
        lastOpenedAt: now - HOUR
      })
      const builtLately = await seedPyramid(actorId, 'yearly:2024:', {
        completedAt: now - 2 * HOUR
      })
      const openedLongAgo = await seedPyramid(actorId, 'yearly:2025:', {
        completedAt: now - 80 * HOUR,
        lastOpenedAt: now - 50 * HOUR
      })
      const neverOpened = await seedPyramid(actorId, 'all_time:all:hiking', {
        completedAt: now - 60 * HOUR
      })
      const justBuilt = await seedPyramid(actorId, 'all_time:all:running', {
        completedAt: now - 200 * HOUR
      })

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 3,
          protectPyramidId: justBuilt.id,
          staleBefore: now - STALE_MS
        })
      ).toBe(2)

      expect(
        await database.getFitnessRouteHeatmapPyramidVariantKeys({ actorId })
      ).toEqual([
        FULL_MAP_PYRAMID_VARIANT,
        'all_time:all:running',
        'yearly:2023:',
        'yearly:2024:'
      ])
      for (const kept of [full, justBuilt, openedLately, builtLately]) {
        expect(await tileCount(kept.id)).toBe(1)
      }
      for (const evicted of [openedLongAgo, neverOpened]) {
        expect(await tileCount(evicted.id)).toBe(0)
      }
    })

    it('never evicts the full map, even keeping one variant', async () => {
      const actorId = await createActor(database)
      const full = await seedPyramid(actorId, FULL_MAP_PYRAMID_VARIANT)
      const older = await seedPyramid(actorId, 'yearly:2024:')
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 1,
          protectPyramidId: justBuilt.id,
          staleBefore: Date.now() - STALE_MS
        })
      ).toBe(1)
      expect(
        await database.getFitnessRouteHeatmapPyramidVariantKeys({ actorId })
      ).toEqual([FULL_MAP_PYRAMID_VARIANT, 'yearly:2025:'])
      expect(await tileCount(full.id)).toBe(1)
      expect(await tileCount(older.id)).toBe(0)
    })

    it('keeps a build that is still heartbeating, and evicts an abandoned one', async () => {
      const actorId = await createActor(database)
      const now = Date.now()
      const live = await seedPyramid(actorId, 'yearly:2023:', {
        status: 'generating',
        updatedAt: now
      })
      const abandoned = await seedPyramid(actorId, 'yearly:2024:', {
        status: 'generating',
        updatedAt: now - 10 * STALE_MS
      })
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 1,
          protectPyramidId: justBuilt.id,
          staleBefore: now - STALE_MS
        })
      ).toBe(1)
      expect(await tileCount(live.id)).toBe(1)
      expect(await tileCount(abandoned.id)).toBe(0)
    })

    it('leaves a row a claim took between the read and the delete', async () => {
      const actorId = await createActor(database)
      const taken = await seedPyramid(actorId, 'yearly:2024:')
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')

      // A claim lands in the window: it moves the token and starts the build.
      const claim = interfereAfterStatement(isVariantRead, () =>
        getDb()
          .updateTable('fitness_route_heatmap_pyramids')
          .set({
            claimSeq: taken.claimSeq + 1,
            status: 'generating',
            updatedAt: new Date()
          })
          .where('id', '=', taken.id)
      )

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 1,
          protectPyramidId: justBuilt.id,
          staleBefore: Date.now() - STALE_MS
        })
      ).toBe(0)
      expect(claim.fired).toBe(true)
      expect(await pyramidRow(taken.id)).toMatchObject({ status: 'generating' })
      expect(await tileCount(taken.id)).toBe(1)
    })

    it('leaves a row rebuilt in full between the read and the delete', async () => {
      // The token alone catches this one: the rebuild finished, so the row is
      // `completed` again and the status guard would let it go — but it was
      // just built, so it is no longer the least recently used.
      const actorId = await createActor(database)
      const rebuilt = await seedPyramid(actorId, 'yearly:2024:')
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')

      const rebuild = interfereAfterStatement(isVariantRead, () =>
        getDb()
          .updateTable('fitness_route_heatmap_pyramids')
          .set({
            claimSeq: rebuilt.claimSeq + 1,
            completedAt: new Date()
          })
          .where('id', '=', rebuilt.id)
      )

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 1,
          protectPyramidId: justBuilt.id,
          staleBefore: Date.now() - STALE_MS
        })
      ).toBe(0)
      expect(rebuild.fired).toBe(true)
      expect(await tileCount(rebuilt.id)).toBe(1)
    })

    it('starts an evicted variant afresh, and refuses the old build its writes', async () => {
      const actorId = await createActor(database)
      const evicted = await seedPyramid(actorId, 'yearly:2024:')
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')
      await database.evictFitnessRouteHeatmapVariantPyramids({
        actorId,
        keep: 1,
        protectPyramidId: justBuilt.id,
        staleBefore: Date.now() - STALE_MS
      })

      expect(
        await database.upsertFitnessRouteHeatmapTiles({
          actorId,
          ...fence(evicted),
          version: evicted.version,
          tiles: [tile('5:2:2')]
        })
      ).toBe(false)
      expect(await tileCount(evicted.id)).toBe(0)

      const rebuilt = await claimBuild(database, actorId, 'yearly:2024:')
      expect(rebuilt.id).not.toBe(evicted.id)
      expect(rebuilt).toMatchObject({ claimSeq: 1, version: 1 })
    })

    it('leaves a build that completed between the read and the delete', async () => {
      // Read as abandoned, then finished by its own worker: completion moves
      // the status but not the token, and the map it just built is not
      // least recently used any more.
      const actorId = await createActor(database)
      const finishing = await seedPyramid(actorId, 'yearly:2024:', {
        status: 'generating',
        updatedAt: Date.now() - 10 * STALE_MS
      })
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')

      const completion = interfereAfterStatement(isVariantRead, () =>
        getDb()
          .updateTable('fitness_route_heatmap_pyramids')
          .set({ status: 'completed', completedAt: new Date() })
          .where('id', '=', finishing.id)
      )

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 1,
          protectPyramidId: justBuilt.id,
          staleBefore: Date.now() - STALE_MS
        })
      ).toBe(0)
      expect(completion.fired).toBe(true)
      expect(await tileCount(finishing.id)).toBe(1)
    })

    it('leaves a map opened between the read and the delete', async () => {
      const actorId = await createActor(database)
      const opened = await seedPyramid(actorId, 'yearly:2024:', {
        completedAt: Date.now() - 50 * HOUR,
        lastOpenedAt: Date.now() - 40 * HOUR
      })
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')

      const touch = interfereAfterStatement(isVariantRead, () =>
        getDb()
          .updateTable('fitness_route_heatmap_pyramids')
          .set({ lastOpenedAt: new Date() })
          .where('id', '=', opened.id)
      )

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 1,
          protectPyramidId: justBuilt.id,
          staleBefore: Date.now() - STALE_MS
        })
      ).toBe(0)
      expect(touch.fired).toBe(true)
      expect(await tileCount(opened.id)).toBe(1)
    })

    it('ranks a variant never built nor opened oldest, however new', async () => {
      // An abandoned first build (a continuation that outlived its row, say)
      // must not push out a map the owner has.
      const actorId = await createActor(database)
      const now = Date.now()
      const used = await seedPyramid(actorId, 'yearly:2023:', {
        completedAt: now - 100 * HOUR
      })
      const neverBuilt = await seedPyramid(actorId, 'yearly:2024:', {
        status: 'failed'
      })
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 2,
          protectPyramidId: justBuilt.id,
          staleBefore: now - STALE_MS
        })
      ).toBe(1)
      expect(await tileCount(used.id)).toBe(1)
      expect(await tileCount(neverBuilt.id)).toBe(0)
    })

    it("touches no other actor's pyramids", async () => {
      const actorId = await createActor(database)
      const otherActorId = await createActor(database)
      const theirs = await seedPyramid(otherActorId, 'yearly:2024:')
      const justBuilt = await seedPyramid(actorId, 'yearly:2025:')

      expect(
        await database.evictFitnessRouteHeatmapVariantPyramids({
          actorId,
          keep: 1,
          protectPyramidId: justBuilt.id,
          staleBefore: Date.now() - STALE_MS
        })
      ).toBe(0)
      expect(await tileCount(theirs.id)).toBe(1)
    })
  })
  describe('deleteFitnessRouteHeatmapVariantPyramids', () => {
    it('deletes the named variants with their tiles, never the full map', async () => {
      const actorId = await createActor(database)
      const otherActorId = await createActor(database)
      const full = await seedPyramid(actorId, FULL_MAP_PYRAMID_VARIANT)
      const gone = await seedPyramid(actorId, 'all_time:all:hiking')
      const kept = await seedPyramid(actorId, 'yearly:2025:')
      const theirs = await seedPyramid(otherActorId, 'all_time:all:hiking')

      expect(
        await database.deleteFitnessRouteHeatmapVariantPyramids({
          actorId,
          variantKeys: [FULL_MAP_PYRAMID_VARIANT, 'all_time:all:hiking'],
          staleBefore: Date.now() - STALE_MS,
          completedBefore: Date.now()
        })
      ).toBe(1)
      expect(
        await database.getFitnessRouteHeatmapPyramidVariantKeys({ actorId })
      ).toEqual([FULL_MAP_PYRAMID_VARIANT, 'yearly:2025:'])
      expect(await tileCount(gone.id)).toBe(0)
      for (const left of [full, kept, theirs]) {
        expect(await tileCount(left.id)).toBe(1)
      }
    })

    it('leaves a variant built since the caller read its activities', async () => {
      const actorId = await createActor(database)
      const readAt = Date.now()
      const rebuilt = await seedPyramid(actorId, 'all_time:all:hiking', {
        completedAt: readAt + 1_000
      })
      const stale = await seedPyramid(actorId, 'yearly:2019:', {
        completedAt: readAt - HOUR
      })

      expect(
        await database.deleteFitnessRouteHeatmapVariantPyramids({
          actorId,
          variantKeys: ['all_time:all:hiking', 'yearly:2019:'],
          staleBefore: readAt - STALE_MS,
          completedBefore: readAt
        })
      ).toBe(1)
      expect(await tileCount(rebuilt.id)).toBe(1)
      expect(await tileCount(stale.id)).toBe(0)
    })

    it('leaves a build of the variant that is still heartbeating', async () => {
      // The caller read "no activities" a moment ago; a live build says the
      // scope has some again.
      const actorId = await createActor(database)
      const now = Date.now()
      const live = await seedPyramid(actorId, 'all_time:all:hiking', {
        status: 'generating',
        updatedAt: now
      })
      const abandoned = await seedPyramid(actorId, 'yearly:2019:', {
        status: 'generating',
        updatedAt: now - 10 * STALE_MS
      })

      expect(
        await database.deleteFitnessRouteHeatmapVariantPyramids({
          actorId,
          variantKeys: ['all_time:all:hiking', 'yearly:2019:'],
          staleBefore: now - STALE_MS,
          completedBefore: now
        })
      ).toBe(1)
      expect(await tileCount(live.id)).toBe(1)
      expect(await tileCount(abandoned.id)).toBe(0)
    })
  })
})
