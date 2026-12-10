import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  PRE_PARSED_ROUTE_DATA_VERSION,
  savePreParsedRouteData
} from '@/lib/services/fitness-files/fileRouteDataCache'
import {
  MAX_INITIAL_ROUTE_DATA_BYTES,
  loadInitialRouteData
} from '@/lib/services/fitness-files/initialRouteData'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

const STATUS_ID = 'https://llun.test/users/test1/statuses/initial-route-data'

const preParsed = {
  version: PRE_PARSED_ROUTE_DATA_VERSION,
  totalDurationSeconds: 600,
  routeSamples: [
    { lat: 37.77, lng: -122.42, elapsedSeconds: 0, distanceMeters: 0 },
    { lat: 37.775, lng: -122.415, elapsedSeconds: 300, distanceMeters: 500 },
    { lat: 37.78, lng: -122.41, elapsedSeconds: 600, distanceMeters: 1000 }
  ],
  powerSeries: [150, 180, 200]
}

describe('loadInitialRouteData', () => {
  const { database, prepare } = createTestDatabase()
  let actor: Actor
  let counter = 0

  const createFile = async ({
    statusId = STATUS_ID,
    completed = true,
    cached = true,
    payload = preParsed
  }: {
    statusId?: string
    completed?: boolean
    cached?: boolean
    payload?: typeof preParsed
  } = {}) => {
    counter += 1
    const file = await database.createFitnessFile({
      actorId: actor.id,
      statusId,
      path: `fitness/initial-${counter}.fit`,
      fileName: `initial-${counter}.fit`,
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 1024
    })
    if (completed) {
      await database.updateFitnessFileProcessingStatus(file!.id, 'completed')
    }
    if (cached) {
      await savePreParsedRouteData(database, {
        fitnessFileId: file!.id,
        actorId: actor.id,
        payload
      })
    }
    return file!.id
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    actor = (await database.getActorFromUsername({
      username: seedActor1.username,
      domain: seedActor1.domain
    })) as Actor
    for (const id of [STATUS_ID, `${STATUS_ID}-other`]) {
      await database.createNote({
        id,
        url: id,
        actorId: actor.id,
        text: 'Ride',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })
    }
    // A hidden zone around the first sample.
    await database.createFitnessSettings({
      actorId: actor.id,
      serviceType: 'general',
      privacyHomeLatitude: 37.77,
      privacyHomeLongitude: -122.42,
      privacyHideRadiusMeters: 200
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('returns the cached route data for the file on the page', async () => {
    const fitnessFileId = await createFile()

    const result = await loadInitialRouteData(database, {
      fitnessFileId,
      statusId: STATUS_ID,
      viewerAccountId: null
    })

    expect(result?.fitnessFileId).toBe(fitnessFileId)
    expect(result?.data.totalDurationSeconds).toBe(600)
    expect(result?.data.powerSeries).toEqual([150, 180, 200])
  })

  it('trims the hidden zone for a visitor, as the route-data API does', async () => {
    const fitnessFileId = await createFile()

    const result = await loadInitialRouteData(database, {
      fitnessFileId,
      statusId: STATUS_ID,
      viewerAccountId: 'someone-else'
    })

    expect(result?.data.samples.length).toBeGreaterThan(0)
    expect(
      result?.data.samples.some((sample) => sample.isHiddenByPrivacy)
    ).toBe(false)
    expect(
      result?.data.samples.some(
        (sample) => sample.lat === 37.77 && sample.lng === -122.42
      )
    ).toBe(false)
  })

  it("shows the owner's account the hidden zone, flagged", async () => {
    const fitnessFileId = await createFile()

    const result = await loadInitialRouteData(database, {
      fitnessFileId,
      statusId: STATUS_ID,
      viewerAccountId: actor.account?.id
    })

    expect(result?.data.samples).toHaveLength(3)
    expect(result?.data.samples[0].isHiddenByPrivacy).toBe(true)
  })

  it('leaves the route data to the browser on a cache miss', async () => {
    const fitnessFileId = await createFile({ cached: false })

    expect(
      await loadInitialRouteData(database, {
        fitnessFileId,
        statusId: STATUS_ID
      })
    ).toBeNull()
  })

  it('reads nothing for a file of another status', async () => {
    const fitnessFileId = await createFile({ statusId: `${STATUS_ID}-other` })

    expect(
      await loadInitialRouteData(database, {
        fitnessFileId,
        statusId: STATUS_ID
      })
    ).toBeNull()
  })

  it('reads nothing for a file that is not processed', async () => {
    const fitnessFileId = await createFile({ completed: false })

    expect(
      await loadInitialRouteData(database, {
        fitnessFileId,
        statusId: STATUS_ID
      })
    ).toBeNull()
  })

  it('reads nothing for a missing file', async () => {
    expect(
      await loadInitialRouteData(database, {
        fitnessFileId: 'missing',
        statusId: STATUS_ID
      })
    ).toBeNull()
  })

  it('leaves an oversized payload to the browser', async () => {
    const samples = Array.from({ length: 1_500 }, (_, index) => ({
      lat: 10 + index / 1000,
      lng: 100 + index / 1000,
      elapsedSeconds: index,
      distanceMeters: index
    }))
    const fitnessFileId = await createFile({
      payload: {
        ...preParsed,
        routeSamples: samples,
        // Long enough to pass the cap whatever the sample shape.
        powerSeries: Array.from(
          { length: MAX_INITIAL_ROUTE_DATA_BYTES / 4 },
          () => 999
        )
      }
    })

    expect(
      await loadInitialRouteData(database, {
        fitnessFileId,
        statusId: STATUS_ID
      })
    ).toBeNull()
  })
})
