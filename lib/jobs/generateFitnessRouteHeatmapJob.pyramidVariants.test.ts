import { TILE_LADDER_ZOOMS } from '@/lib/services/fitness-files/heatmapTiles/constants'
import { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'

import {
  KEPT_VARIANT_PYRAMIDS,
  PYRAMID_HEARTBEAT_STALE_MS
} from './generateFitnessRouteHeatmapJob'
import {
  createPyramidHelpers,
  mockParseFitnessFile,
  useHeatmapJobFixtures
} from './generateFitnessRouteHeatmapJob.testUtils'

vi.mock('@/lib/services/fitness-files', async () => {
  const actual = await vi.importActual('@/lib/services/fitness-files')
  return {
    ...actual,
    getFitnessFile: vi.fn()
  }
})

vi.mock('@/lib/services/fitness-files/parseFitnessFile', async () => ({
  parseFitnessFile: vi.fn(),
  isParseableFitnessFileType: vi.fn().mockReturnValue(true)
}))

const mockPublish = vi.fn()
vi.mock('@/lib/services/queue', async () => ({
  getQueue: () => ({ publish: mockPublish })
}))

const RUNNING_VARIANT = 'all_time:all:running'
const YEAR_VARIANT = 'yearly:2026:'

describe('generateFitnessRouteHeatmapJob', () => {
  const { database, getActor, createCompletedFitnessFile } =
    useHeatmapJobFixtures({ mockPublish })
  let actor: Actor

  beforeAll(() => {
    actor = getActor()
  })

  describe('sport and year pyramids', () => {
    const {
      clearPyramid,
      runAllTime,
      seedRoute,
      runPublishedContinuation,
      AMSTERDAM,
      SINGAPORE
    } = createPyramidHelpers({
      database,
      getActor,
      mockPublish
    })

    // The z4 column each fixture route falls in: Amsterdam (lng ~4.9) is
    // column 8, Singapore (lng ~103.8) column 12, so a tile's column says
    // whose route it came from.
    const AMSTERDAM_Z4_X = 8
    const SINGAPORE_Z4_X = 12

    const readVariantTiles = async (variantKey: string) => {
      const pyramid = await database.getFitnessRouteHeatmapPyramid({
        actorId: actor.id,
        variantKey
      })
      if (!pyramid) return []
      const rows = await Promise.all(
        TILE_LADDER_ZOOMS.map((z) =>
          database.getFitnessRouteHeatmapTilesInRange({
            pyramidId: pyramid.id,
            z,
            minX: 0,
            maxX: 2 ** z - 1,
            minY: 0,
            maxY: 2 ** z - 1
          })
        )
      )
      return rows.flat()
    }

    const z4Columns = (tiles: Array<{ z: number; x: number }>) =>
      new Set(tiles.filter((tile) => tile.z === 4).map((tile) => tile.x))

    beforeEach(async () => {
      await clearPyramid()
    })

    afterEach(async () => {
      vi.restoreAllMocks()
      await clearPyramid()
      await database.deleteFitnessRouteHeatmapsForActor({ actorId: actor.id })
    })

    it('builds no pyramid for a sport unless asked to', async () => {
      const fileId = await createCompletedFitnessFile(
        'running',
        new Date('2026-04-15T07:00:00.000Z')
      )
      try {
        await seedRoute(fileId, AMSTERDAM)
        await runAllTime('job-variant-blob-only', { activityType: 'running' })

        const heatmap = await database.getFitnessRouteHeatmapByKey({
          actorId: actor.id,
          activityType: 'running',
          periodType: 'all_time',
          periodKey: 'all'
        })
        expect(heatmap?.status).toBe('completed')
        expect(
          await database.getFitnessRouteHeatmapPyramidVariantKeys({
            actorId: actor.id
          })
        ).toEqual([])
      } finally {
        await database.deleteFitnessFile({ id: fileId })
      }
    })

    it("builds a sport's pyramid from that sport's routes only", async () => {
      const runId = await createCompletedFitnessFile(
        'running',
        new Date('2026-04-15T07:00:00.000Z')
      )
      const rideId = await createCompletedFitnessFile(
        'cycling',
        new Date('2026-04-16T07:00:00.000Z')
      )
      try {
        await seedRoute(runId, AMSTERDAM)
        await seedRoute(rideId, SINGAPORE)
        await runAllTime('job-variant-sport', {
          activityType: 'running',
          buildTiles: true
        })

        const pyramid = await database.getFitnessRouteHeatmapPyramid({
          actorId: actor.id,
          variantKey: RUNNING_VARIANT
        })
        expect(pyramid).toMatchObject({
          status: 'completed',
          activityCount: 1
        })
        const tiles = await readVariantTiles(RUNNING_VARIANT)
        expect(new Set(tiles.map((tile) => tile.z))).toEqual(
          new Set(TILE_LADDER_ZOOMS)
        )
        expect(z4Columns(tiles)).toEqual(new Set([AMSTERDAM_Z4_X]))
        // A variant build leaves the full map alone: it is a separate row.
        expect(
          await database.getFitnessRouteHeatmapPyramidVariantKeys({
            actorId: actor.id
          })
        ).toEqual([RUNNING_VARIANT])
      } finally {
        await database.deleteFitnessFile({ id: runId })
        await database.deleteFitnessFile({ id: rideId })
      }
    })

    it("builds a year's pyramid from that UTC year's routes only", async () => {
      const thisYearId = await createCompletedFitnessFile(
        'running',
        new Date('2026-01-01T00:30:00.000Z')
      )
      // Late on 31 December in UTC, so a local-time year would get it wrong.
      const lastYearId = await createCompletedFitnessFile(
        'running',
        new Date('2025-12-31T23:30:00.000Z')
      )
      try {
        await seedRoute(thisYearId, AMSTERDAM)
        await seedRoute(lastYearId, SINGAPORE)
        await runAllTime('job-variant-year', {
          periodType: 'yearly',
          periodKey: '2026',
          buildTiles: true
        })

        const pyramid = await database.getFitnessRouteHeatmapPyramid({
          actorId: actor.id,
          variantKey: YEAR_VARIANT
        })
        expect(pyramid).toMatchObject({
          status: 'completed',
          activityCount: 1
        })
        expect(z4Columns(await readVariantTiles(YEAR_VARIANT))).toEqual(
          new Set([AMSTERDAM_Z4_X])
        )
      } finally {
        await database.deleteFitnessFile({ id: thisYearId })
        await database.deleteFitnessFile({ id: lastYearId })
      }
    })

    it('never builds a pyramid for a month', async () => {
      const fileId = await createCompletedFitnessFile(
        'running',
        new Date('2026-04-15T07:00:00.000Z')
      )
      try {
        await seedRoute(fileId, AMSTERDAM)
        await runAllTime('job-variant-month', {
          periodType: 'monthly',
          periodKey: '2026-04',
          buildTiles: true
        })

        expect(
          await database.getFitnessRouteHeatmapPyramidVariantKeys({
            actorId: actor.id
          })
        ).toEqual([])
      } finally {
        await database.deleteFitnessFile({ id: fileId })
      }
    })

    it('carries the request to build tiles into its continuation', async () => {
      const firstId = await createCompletedFitnessFile(
        'running',
        new Date('2026-04-16T07:00:00.000Z')
      )
      const secondId = await createCompletedFitnessFile(
        'running',
        new Date('2026-04-15T07:00:00.000Z')
      )
      try {
        await seedRoute(firstId, SINGAPORE)
        await seedRoute(secondId, AMSTERDAM)

        const requestedAt = Date.now()
        const timeoutSpy = vi.spyOn(Date, 'now')
        timeoutSpy.mockReturnValueOnce(0).mockReturnValue(25_000)
        try {
          await runAllTime(
            'job-variant-continued',
            { activityType: 'running', buildTiles: true },
            requestedAt
          )
        } finally {
          timeoutSpy.mockRestore()
        }

        const checkpointed = await database.getFitnessRouteHeatmapPyramid({
          actorId: actor.id,
          variantKey: RUNNING_VARIANT
        })
        expect(checkpointed).toMatchObject({ status: 'generating' })

        const continuation = await runPublishedContinuation(
          'job-variant-continued-2'
        )
        expect(continuation).toMatchObject({
          activityType: 'running',
          buildTiles: true,
          pyramidClaimSeq: checkpointed?.claimSeq
        })

        const pyramid = await database.getFitnessRouteHeatmapPyramid({
          actorId: actor.id,
          variantKey: RUNNING_VARIANT
        })
        expect(pyramid).toMatchObject({ status: 'completed', activityCount: 2 })
        expect(z4Columns(await readVariantTiles(RUNNING_VARIANT))).toEqual(
          new Set([AMSTERDAM_Z4_X, SINGAPORE_Z4_X])
        )
      } finally {
        await database.deleteFitnessFile({ id: firstId })
        await database.deleteFitnessFile({ id: secondId })
      }
    })

    // The scan-coverage check counts the variant's own files, so only an
    // arrival the variant would fold can stop its build completing.
    it.each([
      ['another sport does not stop it', 'cycling', 'completed'],
      ['the same sport hands it back', 'running', 'failed']
    ])(
      'completes or not by the sport that arrived mid-build: %s',
      async (_, arrivingType, expectedStatus) => {
        const firstId = await createCompletedFitnessFile(
          'running',
          new Date('2026-04-15T07:00:00.000Z')
        )
        let arrivedId: string | undefined
        try {
          // Not route-cached, so the arrival is staged from inside the parse.
          mockParseFitnessFile.mockImplementationOnce(async () => {
            arrivedId = await createCompletedFitnessFile(
              arrivingType,
              new Date('2026-04-16T07:00:00.000Z')
            )
            await seedRoute(arrivedId, SINGAPORE)
            return {
              coordinates: AMSTERDAM,
              trackPoints: [],
              totalDistanceMeters: 50_000,
              totalDurationSeconds: 7_200,
              elevationGainMeters: 42,
              activityType: 'running',
              startTime: new Date('2026-04-15T07:00:00.000Z')
            }
          })

          await runAllTime('job-variant-arrival', {
            activityType: 'running',
            buildTiles: true
          })

          expect(
            await database.getFitnessRouteHeatmapPyramid({
              actorId: actor.id,
              variantKey: RUNNING_VARIANT
            })
          ).toMatchObject({ status: expectedStatus })
        } finally {
          await database.deleteFitnessFile({ id: firstId })
          if (arrivedId) await database.deleteFitnessFile({ id: arrivedId })
        }
      }
    )

    it('evicts past the kept variants after a variant completes, never after the full map', async () => {
      const fileId = await createCompletedFitnessFile(
        'running',
        new Date('2026-04-15T07:00:00.000Z')
      )
      const evictSpy = vi.spyOn(
        database,
        'evictFitnessRouteHeatmapVariantPyramids'
      )
      try {
        await seedRoute(fileId, AMSTERDAM)

        await runAllTime('job-variant-full-map')
        expect(evictSpy).not.toHaveBeenCalled()

        const before = Date.now()
        await runAllTime('job-variant-evicts', {
          activityType: 'running',
          buildTiles: true
        })
        const pyramid = await database.getFitnessRouteHeatmapPyramid({
          actorId: actor.id,
          variantKey: RUNNING_VARIANT
        })
        expect(evictSpy).toHaveBeenCalledTimes(1)
        const [params] = evictSpy.mock.calls[0]
        expect(params).toMatchObject({
          actorId: actor.id,
          keep: KEPT_VARIANT_PYRAMIDS,
          protectPyramidId: pyramid?.id
        })
        expect(params.staleBefore).toBeGreaterThanOrEqual(
          before - PYRAMID_HEARTBEAT_STALE_MS
        )
      } finally {
        await database.deleteFitnessFile({ id: fileId })
      }
    })

    it('keeps a completed variant when its eviction fails', async () => {
      const fileId = await createCompletedFitnessFile(
        'running',
        new Date('2026-04-15T07:00:00.000Z')
      )
      vi.spyOn(
        database,
        'evictFitnessRouteHeatmapVariantPyramids'
      ).mockRejectedValue(new Error('database unavailable'))
      const logged = vi.spyOn(logger, 'error').mockImplementation(() => {})
      try {
        await seedRoute(fileId, AMSTERDAM)
        await runAllTime('job-variant-evict-fails', {
          activityType: 'running',
          buildTiles: true
        })

        expect(
          await database.getFitnessRouteHeatmapPyramid({
            actorId: actor.id,
            variantKey: RUNNING_VARIANT
          })
        ).toMatchObject({ status: 'completed', activityCount: 1 })
        const heatmap = await database.getFitnessRouteHeatmapByKey({
          actorId: actor.id,
          activityType: 'running',
          periodType: 'all_time',
          periodKey: 'all'
        })
        expect(heatmap?.status).toBe('completed')
        expect(await readVariantTiles(RUNNING_VARIANT)).not.toEqual([])
        // Logged with the error object, so the report carries its stack.
        expect(logged).toHaveBeenCalledWith(
          expect.objectContaining({
            actorId: actor.id,
            err: expect.objectContaining({ message: 'database unavailable' })
          })
        )
      } finally {
        await database.deleteFitnessFile({ id: fileId })
      }
    })
  })
})
