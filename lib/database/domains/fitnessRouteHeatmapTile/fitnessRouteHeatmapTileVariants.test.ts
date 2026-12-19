import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import {
  claimBuild,
  createActor,
  fence,
  tile
} from '@/lib/database/testing/fitnessRouteHeatmapTileTestHelpers'
import { FULL_MAP_PYRAMID_VARIANT } from '@/lib/types/database/fitnessRouteHeatmapTile'

// Two pyramid rows for one actor, the full map and a year: every write and
// read names a row, so nothing done to one may reach the other.
const YEAR_VARIANT = 'yearly:2024:'

describe('route heatmap pyramid variants', () => {
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    afterAll(async () => {
      await database.destroy()
    })

    const keysIn = async (pyramidId: string) =>
      (
        await database.getFitnessRouteHeatmapTilesInRange({
          pyramidId,
          z: 5,
          minX: 0,
          maxX: 31,
          minY: 0,
          maxY: 31
        })
      )
        .map((row) => `${row.tileKey}@${row.version}`)
        .sort()

    const twoVariants = async () => {
      const actorId = await createActor(database)
      const full = await claimBuild(database, actorId)
      const year = await claimBuild(database, actorId, YEAR_VARIANT)
      return { actorId, full, year }
    }

    it('gives each variant its own row and token', async () => {
      const { actorId, full, year } = await twoVariants()

      expect(full.id).not.toBe(year.id)
      expect(full).toMatchObject({ variantKey: '', claimSeq: 1, version: 1 })
      expect(year).toMatchObject({
        variantKey: YEAR_VARIANT,
        claimSeq: 1,
        version: 1
      })
      expect(
        await database.getFitnessRouteHeatmapPyramid({
          actorId,
          variantKey: YEAR_VARIANT
        })
      ).toMatchObject({ id: year.id })
      expect(
        await database.getFitnessRouteHeatmapPyramid({
          actorId,
          variantKey: 'yearly:2023:'
        })
      ).toBeNull()
    })

    it('keeps flushes, totals and sums apart, even on the same tile key', async () => {
      const { actorId, full, year } = await twoVariants()

      expect(
        await database.upsertFitnessRouteHeatmapTiles({
          actorId,
          ...fence(full),
          version: full.version,
          tiles: [tile('5:1:1', 4), tile('5:1:2', 4)]
        })
      ).toBe(true)
      expect(
        await database.upsertFitnessRouteHeatmapTiles({
          actorId,
          ...fence(year),
          version: year.version,
          tiles: [tile('5:1:1', 9)]
        })
      ).toBe(true)

      expect(await keysIn(full.id)).toEqual(['5:1:1@1', '5:1:2@1'])
      expect(await keysIn(year.id)).toEqual(['5:1:1@1'])
      expect(
        await database.getFitnessRouteHeatmapTileTotals({
          pyramidId: full.id,
          version: 1
        })
      ).toEqual({ tileCount: 2, pointCount: 8 })
      expect(
        await database.getFitnessRouteHeatmapTileTotals({
          pyramidId: year.id,
          version: 1
        })
      ).toEqual({ tileCount: 1, pointCount: 9 })
      expect(
        await database.sumFitnessRouteHeatmapTilePoints({
          pyramidId: year.id,
          z: 5,
          minX: 0,
          maxX: 31,
          minY: 0,
          maxY: 31
        })
      ).toBe(9)
      expect(
        (
          await database.getFitnessRouteHeatmapTilesByKeys({
            pyramidId: year.id,
            tileKeys: ['5:1:1', '5:1:2']
          })
        ).map((row) => row.pointCount)
      ).toEqual([9])
    })

    it("refuses a flush that names one row with the other row's token", async () => {
      const { actorId, full, year } = await twoVariants()

      // Both rows are at claimSeq 1, so the token alone matches either.
      expect(
        await database.upsertFitnessRouteHeatmapTiles({
          actorId,
          pyramidId: year.id,
          claimSeq: full.claimSeq + 1,
          version: year.version,
          tiles: [tile('5:2:2')]
        })
      ).toBe(false)
      expect(await keysIn(year.id)).toEqual([])
      expect(await keysIn(full.id)).toEqual([])
    })

    it("sweeps only the row's own older tiles", async () => {
      const { actorId, full, year } = await twoVariants()
      await database.upsertFitnessRouteHeatmapTiles({
        actorId,
        ...fence(full),
        version: full.version,
        tiles: [tile('5:3:1')]
      })
      await database.upsertFitnessRouteHeatmapTiles({
        actorId,
        ...fence(year),
        version: year.version,
        tiles: [tile('5:3:1')]
      })

      // The year's next build sweeps below its own version 2.
      const next = await database.claimFitnessRouteHeatmapPyramidBuild({
        actorId,
        variantKey: YEAR_VARIANT,
        requestedAt: Date.now(),
        staleBefore: Date.now() + 1_000
      })
      expect(next).toMatchObject({ claimed: true, resumed: false })
      if (!next.claimed) throw new Error('expected a claim')
      expect(next.pyramid).toMatchObject({ id: year.id, version: 2 })

      expect(
        await database.deleteStaleFitnessRouteHeatmapTiles({
          actorId,
          ...fence(next.pyramid),
          beforeVersion: next.pyramid.version
        })
      ).toBe(1)
      expect(await keysIn(year.id)).toEqual([])
      expect(await keysIn(full.id)).toEqual(['5:3:1@1'])
    })

    it("never resumes a variant from the other row's build", async () => {
      const actorId = await createActor(database)
      const full = await claimBuild(database, actorId)

      const claim = await database.claimFitnessRouteHeatmapPyramidBuild({
        actorId,
        variantKey: YEAR_VARIANT,
        requestedAt: Date.now(),
        staleBefore: Date.now() - 120_000,
        resumeBuild: fence(full)
      })
      expect(claim).toMatchObject({ claimed: true, resumed: false })
      if (!claim.claimed) throw new Error('expected a claim')
      expect(claim.pyramid.id).not.toBe(full.id)
      expect(claim.pyramid.variantKey).toBe(YEAR_VARIANT)

      expect(
        await database.getFitnessRouteHeatmapPyramid({
          actorId,
          variantKey: FULL_MAP_PYRAMID_VARIANT
        })
      ).toMatchObject({ id: full.id, claimSeq: full.claimSeq })
    })

    it('clears every variant of the actor with its tiles, and no other actor', async () => {
      const { actorId, full, year } = await twoVariants()
      const other = await createActor(database)
      const otherFull = await claimBuild(database, other)
      for (const [owner, build] of [
        [actorId, full],
        [actorId, year],
        [other, otherFull]
      ] as const) {
        await database.upsertFitnessRouteHeatmapTiles({
          actorId: owner,
          ...fence(build),
          version: build.version,
          tiles: [tile('5:4:1'), tile('5:4:2')]
        })
      }

      expect(
        await database.deleteFitnessRouteHeatmapPyramidAndTilesForActor({
          actorId
        })
      ).toBe(4)
      for (const variantKey of [FULL_MAP_PYRAMID_VARIANT, YEAR_VARIANT]) {
        expect(
          await database.getFitnessRouteHeatmapPyramid({ actorId, variantKey })
        ).toBeNull()
      }
      expect(await keysIn(full.id)).toEqual([])
      expect(await keysIn(year.id)).toEqual([])
      expect(await keysIn(otherFull.id)).toEqual(['5:4:1@1', '5:4:2@1'])
    })
  })
})
