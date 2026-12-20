import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import { createActor } from '@/lib/database/testing/fitnessRouteHeatmapTileTestHelpers'
import { Database } from '@/lib/database/types'
import {
  FITNESS_FILE_ROUTE_SOURCE_VERSION,
  buildFitnessFileRoutePoints
} from '@/lib/services/fitness-files/fileRouteCache'

describe('getRouteHeatmapFilterOptions', () => {
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    afterAll(async () => {
      await database.destroy()
    })

    let fileSequence = 0
    const addActivity = async (
      db: Database,
      actorId: string,
      {
        activityType,
        startedAt,
        hasMapData = true,
        processingStatus = 'completed',
        isPrimary = true
      }: {
        activityType: string | null
        startedAt: string | null
        hasMapData?: boolean
        processingStatus?: 'completed' | 'failed'
        isPrimary?: boolean
      }
    ) => {
      fileSequence += 1
      const file = await db.createFitnessFile({
        actorId,
        path: `fitness/filter-options-${fileSequence}.fit`,
        fileName: `filter-options-${fileSequence}.fit`,
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 1024
      })
      await db.updateFitnessFileProcessingStatus(file!.id, processingStatus)
      await db.updateFitnessFilePrimary(file!.id, isPrimary)
      await db.updateFitnessFileActivityData(file!.id, {
        ...(activityType !== null ? { activityType } : {}),
        ...(startedAt !== null
          ? { activityStartTime: new Date(startedAt) }
          : {}),
        hasMapData
      })
      return file!.id
    }

    it('lists each sport with its UTC years, and every year, newest first', async () => {
      const actorId = await createActor(database)
      await addActivity(database, actorId, {
        activityType: 'running',
        startedAt: '2024-06-01T07:00:00.000Z'
      })
      await addActivity(database, actorId, {
        activityType: 'running',
        startedAt: '2026-03-01T07:00:00.000Z'
      })
      // 31 December in UTC, though 1 January in most of Asia. Vitest pins
      // TZ=UTC, so this documents the rule more than it guards it: the code
      // reads getUTCFullYear for that reason.
      await addActivity(database, actorId, {
        activityType: 'cycling',
        startedAt: '2025-12-31T23:30:00.000Z'
      })

      expect(await database.getRouteHeatmapFilterOptions({ actorId })).toEqual({
        sports: [
          { activityType: 'cycling', years: [2025] },
          { activityType: 'running', years: [2026, 2024] }
        ],
        years: [2026, 2025, 2024]
      })
    })

    it('counts only activities a heatmap would draw', async () => {
      const actorId = await createActor(database)
      const otherActorId = await createActor(database)
      await addActivity(database, actorId, {
        activityType: 'running',
        startedAt: '2026-03-01T07:00:00.000Z'
      })
      await addActivity(database, actorId, {
        activityType: 'swimming',
        startedAt: '2023-03-01T07:00:00.000Z',
        hasMapData: false
      })
      await addActivity(database, actorId, {
        activityType: 'hiking',
        startedAt: '2022-03-01T07:00:00.000Z',
        processingStatus: 'failed'
      })
      await addActivity(database, actorId, {
        activityType: 'rowing',
        startedAt: '2021-03-01T07:00:00.000Z',
        isPrimary: false
      })
      const deletedId = await addActivity(database, actorId, {
        activityType: 'walking',
        startedAt: '2020-03-01T07:00:00.000Z'
      })
      await database.deleteFitnessFile({ id: deletedId })
      await addActivity(database, otherActorId, {
        activityType: 'skiing',
        startedAt: '2019-03-01T07:00:00.000Z'
      })

      expect(await database.getRouteHeatmapFilterOptions({ actorId })).toEqual({
        sports: [{ activityType: 'running', years: [2026] }],
        years: [2026]
      })
    })

    it('counts a route held only in the route cache', async () => {
      // A private activity's map image is skipped, so `hasMapData` alone
      // would leave its sport out of the menu though the heatmap draws it.
      const actorId = await createActor(database)
      const cachedId = await addActivity(database, actorId, {
        activityType: 'running',
        startedAt: '2026-03-01T07:00:00.000Z',
        hasMapData: false
      })
      await database.upsertFitnessFileRoute({
        fitnessFileId: cachedId,
        actorId,
        points: buildFitnessFileRoutePoints([
          { lat: 52.0, lng: 4.88 },
          { lat: 52.01, lng: 4.89 }
        ]),
        sourceVersion: FITNESS_FILE_ROUTE_SOURCE_VERSION
      })

      expect(await database.getRouteHeatmapFilterOptions({ actorId })).toEqual({
        sports: [{ activityType: 'running', years: [2026] }],
        years: [2026]
      })
    })

    it('does not count a cached route with no points', async () => {
      const actorId = await createActor(database)
      const emptyId = await addActivity(database, actorId, {
        activityType: 'swimming',
        startedAt: '2026-03-01T07:00:00.000Z',
        hasMapData: false
      })
      await database.upsertFitnessFileRoute({
        fitnessFileId: emptyId,
        actorId,
        points: buildFitnessFileRoutePoints([]),
        sourceVersion: FITNESS_FILE_ROUTE_SOURCE_VERSION
      })

      expect(await database.getRouteHeatmapFilterOptions({ actorId })).toEqual({
        sports: [],
        years: []
      })
    })

    it('offers only what a request could name: trimmed sports, years a yearly map accepts', async () => {
      const actorId = await createActor(database)
      await addActivity(database, actorId, {
        activityType: ' running ',
        startedAt: '2026-03-01T07:00:00.000Z'
      })
      await addActivity(database, actorId, {
        activityType: 'cycling',
        startedAt: '1969-07-20T20:17:00.000Z'
      })

      expect(await database.getRouteHeatmapFilterOptions({ actorId })).toEqual({
        sports: [{ activityType: 'cycling', years: [] }],
        years: [2026]
      })
    })

    it('lists a sport with no start time under no year, and an untyped route under its year only', async () => {
      const actorId = await createActor(database)
      await addActivity(database, actorId, {
        activityType: 'running',
        startedAt: null
      })
      await addActivity(database, actorId, {
        activityType: null,
        startedAt: '2026-03-01T07:00:00.000Z'
      })

      expect(await database.getRouteHeatmapFilterOptions({ actorId })).toEqual({
        sports: [{ activityType: 'running', years: [] }],
        years: [2026]
      })
    })
  })
})
