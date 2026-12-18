import { getDatabase } from '@/lib/database'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { getFitnessFileBuffer } from '@/lib/services/fitness-files'
import {
  PRE_PARSED_ROUTE_DATA_VERSION,
  savePreParsedRouteData
} from '@/lib/services/fitness-files/fileRouteDataCache'
import { parseFitnessFile } from '@/lib/services/fitness-files/parseFitnessFile'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'

import {
  backfillFitnessTrainingLoadScript,
  parseArgs
} from './backfillFitnessTrainingLoad'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn()
}))

vi.mock('@/lib/services/fitness-files', () => ({
  getFitnessFileBuffer: vi.fn()
}))

vi.mock('@/lib/services/fitness-files/parseFitnessFile', () => ({
  isParseableFitnessFileType: vi.fn().mockReturnValue(true),
  parseFitnessFile: vi.fn()
}))

vi.mock('./describeConnection', () => ({
  printDatabaseBanner: vi.fn()
}))

describe('backfillFitnessTrainingLoad parseArgs', () => {
  it('parses actor-id, force, and dry-run flags', () => {
    expect(
      parseArgs(['--actor-id', ACTOR1_ID, '--force', '--dry-run=false'])
    ).toEqual({ actorId: ACTOR1_ID, force: true, dryRun: false })
    expect(() => parseArgs(['--force'])).toThrow()
  })
})

describe('backfillFitnessTrainingLoadScript', () => {
  const { database, prepare } = createTestDatabase()
  // The script closes the database it is handed; keep the shared one open.
  const scriptDatabase = { ...database, destroy: vi.fn() } as Database

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    vi.mocked(getDatabase).mockReturnValue(scriptDatabase)
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterAll(async () => {
    await database.destroy()
  })

  let sequence = 0
  const createActivity = async ({
    posted = true,
    primary = true
  }: { posted?: boolean; primary?: boolean } = {}) => {
    sequence += 1
    const statusId = `${ACTOR1_ID}/statuses/load-backfill-${sequence}`
    if (posted) {
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        to: [],
        cc: [],
        text: `Backfill ${sequence}`
      })
    }
    const file = await database.createFitnessFile({
      actorId: ACTOR1_ID,
      ...(posted ? { statusId } : {}),
      path: `fitness/load-backfill-${sequence}.fit`,
      fileName: `load-backfill-${sequence}.fit`,
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 128
    })
    await database.updateFitnessFileActivityData(file!.id, {
      activityType: 'ride',
      activityStartTime: new Date(Date.UTC(2026, 3, sequence))
    })
    await database.updateFitnessFileProcessingStatus(file!.id, 'completed')
    if (!primary) await database.updateFitnessFilePrimary(file!.id, false)
    return { fitnessFileId: file!.id, statusId }
  }

  // A cached 10 minute ride at `watts` and 150 bpm.
  const cacheRide = (fitnessFileId: string, watts: number) =>
    savePreParsedRouteData(database, {
      fitnessFileId,
      actorId: ACTOR1_ID,
      payload: {
        version: PRE_PARSED_ROUTE_DATA_VERSION,
        totalDurationSeconds: 600,
        powerSeries: new Array(600).fill(watts),
        heartRateSeries: new Array(600).fill(150)
      }
    })
  const loadOf = async (fitnessFileId: string) =>
    (await database.getFitnessFileLoads({ actorId: ACTOR1_ID })).find(
      (load) => load.fitnessFileId === fitnessFileId
    )

  it('fills loads from the cached route data or the stored file, then resumes', async () => {
    const cachedRide = await createActivity()
    await cacheRide(cachedRide.fitnessFileId, 240)
    // No cache: parsed from storage, five minutes of heart rate and no power.
    const storedRide = await createActivity()
    vi.mocked(getFitnessFileBuffer).mockResolvedValue(Buffer.from('fit'))
    vi.mocked(parseFitnessFile).mockResolvedValue({
      coordinates: [],
      trackPoints: [],
      metricPoints: Array.from({ length: 300 }, (_, index) => ({
        timestamp: new Date(Date.UTC(2026, 3, 2, 7, 0, index)),
        heartRate: 140
      })),
      totalDistanceMeters: 0,
      totalDurationSeconds: 300,
      activityType: 'ride',
      heartRateSeries: new Array(300).fill(140)
    })
    const unposted = await createActivity({ posted: false })

    expect(
      await backfillFitnessTrainingLoadScript(['--actor-id', ACTOR1_ID])
    ).toBe(0)

    expect(await loadOf(cachedRide.fitnessFileId)).toMatchObject({
      powerSeconds: 600,
      normalizedPower: 240,
      heartRateHistogram: [[150, 600]]
    })
    expect(await loadOf(storedRide.fitnessFileId)).toMatchObject({
      normalizedPower: null,
      heartRateHistogram: [[140, 300]]
    })
    expect(
      await database.getFitnessFileLoadIds({
        fitnessFileIds: [unposted.fitnessFileId]
      })
    ).toEqual([])
    expect(parseFitnessFile).toHaveBeenCalledTimes(1)

    // A second run finds both files done and computes nothing again.
    const save = vi.spyOn(scriptDatabase, 'replaceFitnessFileLoad')
    expect(
      await backfillFitnessTrainingLoadScript(['--actor-id', ACTOR1_ID])
    ).toBe(0)
    expect(save).not.toHaveBeenCalled()
  })

  it('writes nothing on a dry run and recomputes with --force', async () => {
    const ride = await createActivity()
    await cacheRide(ride.fitnessFileId, 200)

    await backfillFitnessTrainingLoadScript([
      '--actor-id',
      ACTOR1_ID,
      '--dry-run'
    ])
    expect(await loadOf(ride.fitnessFileId)).toBeUndefined()

    await backfillFitnessTrainingLoadScript(['--actor-id', ACTOR1_ID])
    expect((await loadOf(ride.fitnessFileId))?.normalizedPower).toBe(200)

    await cacheRide(ride.fitnessFileId, 260)
    await backfillFitnessTrainingLoadScript(['--actor-id', ACTOR1_ID])
    expect((await loadOf(ride.fitnessFileId))?.normalizedPower).toBe(200)
    await backfillFitnessTrainingLoadScript([
      '--actor-id',
      ACTOR1_ID,
      '--force'
    ])
    expect((await loadOf(ride.fitnessFileId))?.normalizedPower).toBe(260)
  })

  it('skips secondary recordings, which never count', async () => {
    const secondary = await createActivity({ primary: false })
    await cacheRide(secondary.fitnessFileId, 250)

    await backfillFitnessTrainingLoadScript(['--actor-id', ACTOR1_ID])

    expect(
      await database.getFitnessFileLoadIds({
        fitnessFileIds: [secondary.fitnessFileId]
      })
    ).toEqual([])
  })
})
