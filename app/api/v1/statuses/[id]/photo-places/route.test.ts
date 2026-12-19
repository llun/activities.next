import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  PRE_PARSED_ROUTE_DATA_VERSION,
  savePreParsedRouteData
} from '@/lib/services/fitness-files/fileRouteDataCache'
import { getQueue } from '@/lib/services/queue'
import { seedDatabase } from '@/lib/stub/database'
import {
  ACTOR1_FOLLOWER_URL,
  ACTOR1_ID,
  seedActor1
} from '@/lib/stub/seed/actor1'
import { seedActor2 } from '@/lib/stub/seed/actor2'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { urlToId } from '@/lib/utils/urlToId'

import { GET, POST } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    host: 'llun.test',
    allowEmails: [],
    secretPhase: 'test-secret'
  })
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: () => undefined
  })
}))

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

const RIDE_START = Date.parse('2026-06-01T08:00:00.000Z')
// 200 samples 10 s apart heading north from the privacy zone's centre.
const ZONE = { latitude: 52, longitude: 13, hideRadiusMeters: 200 }
const routeSamples = Array.from({ length: 200 }, (_, index) => ({
  lat: 52 + index * 0.0001,
  lng: 13,
  elapsedSeconds: index * 10,
  timestamp: RIDE_START + index * 10_000
}))

const path = (statusId: string, query = '') =>
  `https://llun.test/api/v1/statuses/${urlToId(statusId)}/photo-places${query}`

const callGet = (statusId: string, query = '') =>
  GET(new NextRequest(path(statusId, query)), {
    params: Promise.resolve({ id: urlToId(statusId) })
  })

const callPost = (statusId: string, body: unknown) =>
  POST(
    new NextRequest(path(statusId), {
      method: 'POST',
      headers: {
        Origin: 'https://llun.test',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    }),
    { params: Promise.resolve({ id: urlToId(statusId) }) }
  )

interface PhotoEntity {
  id: string
  taken_at: string
  camera_gear_id: string | null
  placement: {
    status: string
    latitude?: number
    longitude?: number
    distance_meters?: number | null
    hidden_by_privacy?: boolean
  }
}

describe('/api/v1/statuses/[id]/photo-places', () => {
  const { database, prepare } = createTestDatabase()
  let cameraId: string

  const seedRide = async (
    suffix: string,
    { cached = true }: { cached?: boolean } = {}
  ) => {
    const statusId = `${ACTOR1_ID}/statuses/photo-places-${suffix}`
    const status = await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'Morning ride',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [ACTOR1_FOLLOWER_URL]
    })
    const file = await database.createFitnessFile({
      actorId: ACTOR1_ID,
      statusId: status.id,
      path: `fitness/photo-places-${suffix}.fit`,
      fileName: `photo-places-${suffix}.fit`,
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 1_024
    })
    await database.updateFitnessFileProcessingStatus(file!.id, 'completed')
    if (cached) {
      await savePreParsedRouteData(database, {
        fitnessFileId: file!.id,
        actorId: ACTOR1_ID,
        payload: {
          version: PRE_PARSED_ROUTE_DATA_VERSION,
          totalDurationSeconds: 1_990,
          routeSamples
        }
      })
    }

    const photo = async (
      name: string,
      details: Record<string, unknown>,
      attachment: { isRouteMap?: boolean } = {}
    ) => {
      const media = await database.createMedia({
        actorId: ACTOR1_ID,
        original: {
          path: `medias/photo-places-${suffix}-${name}.jpg`,
          bytes: 1_000,
          mimeType: 'image/jpeg',
          metaData: { width: 100, height: 100 }
        },
        details
      })
      await database.createAttachment({
        actorId: ACTOR1_ID,
        statusId: status.id,
        mediaType: 'image/jpeg',
        url: `https://llun.test/medias/${suffix}-${name}.jpg`,
        width: 100,
        height: 100,
        name,
        mediaId: media!.id,
        ...attachment
      })
      return media!.id
    }

    const ids = {
      // Half way along the ride.
      middle: await photo('middle', {
        takenAt: RIDE_START + 1_000_000,
        cameraGearId: cameraId
      }),
      // Two hours early: before the ride at any offset under two hours.
      early: await photo('early', { takenAt: RIDE_START - 2 * 3_600_000 }),
      // Five seconds in, inside the privacy zone at the start.
      start: await photo('start', { takenAt: RIDE_START + 5_000 }),
      // Already placed by the owner: left alone.
      placed: await photo('placed', {
        takenAt: RIDE_START + 500_000,
        placeLatitude: 1,
        placeLongitude: 2,
        placePrecision: 'exact'
      }),
      // No time: cannot be placed.
      untimed: await photo('untimed', {}),
      // The ride's own route map.
      routeMap: await photo(
        'route-map',
        { takenAt: RIDE_START + 600_000 },
        { isRouteMap: true }
      )
    }
    return { statusId: status.id, ids }
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database

    cameraId = (
      await database.createGalleryGear({
        actorId: ACTOR1_ID,
        kind: 'camera',
        name: 'Photo places camera'
      })
    ).id
    await database.updateGallerySettings({
      actorId: ACTOR1_ID,
      defaultPlacePrecision: 'area'
    })
    const existing = await database.getFitnessSettings({
      actorId: ACTOR1_ID,
      serviceType: 'general'
    })
    if (existing) {
      await database.updateFitnessSettings({
        id: existing.id,
        privacyLocations: [ZONE]
      })
    } else {
      await database.createFitnessSettings({
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [ZONE]
      })
    }
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
  })

  it('offers the post’s unplaced, timed photos, each placed on the ride', async () => {
    const { statusId, ids } = await seedRide('get')

    const response = await callGet(statusId)
    expect(response.status).toBe(200)
    const json = (await response.json()) as {
      track: string
      clock_offset_seconds: number
      remembered_clock_offset_seconds: number | null
      suggested_clock_offset_seconds: number | null
      photos: PhotoEntity[]
    }
    expect(json.track).toBe('ready')
    expect(json.remembered_clock_offset_seconds).toBeNull()
    expect(json.suggested_clock_offset_seconds).toBe(0)
    expect(json.clock_offset_seconds).toBe(0)

    const byId = new Map(json.photos.map((photo) => [photo.id, photo]))
    expect([...byId.keys()].sort()).toEqual(
      [ids.middle, ids.early, ids.start].sort()
    )
    expect(byId.get(ids.middle)).toMatchObject({
      camera_gear_id: cameraId,
      taken_at: new Date(RIDE_START + 1_000_000).toISOString(),
      placement: {
        status: 'placed',
        latitude: 52.01,
        longitude: 13,
        hidden_by_privacy: false
      }
    })
    expect(byId.get(ids.middle)?.placement.distance_meters).toBeCloseTo(
      1_112,
      -1
    )
    expect(byId.get(ids.early)?.placement).toEqual({ status: 'before' })
    expect(byId.get(ids.start)?.placement).toMatchObject({
      status: 'placed',
      hidden_by_privacy: true
    })
  })

  it('places the photos at the asked clock offset', async () => {
    const { statusId, ids } = await seedRide('get-offset')

    // Two hours later: the early photo lands at the ride's start, and the
    // middle photo after the ride.
    const response = await callGet(statusId, '?clock_offset_seconds=7200')
    const json = (await response.json()) as { photos: PhotoEntity[] }
    const byId = new Map(json.photos.map((photo) => [photo.id, photo]))
    expect(byId.get(ids.early)?.placement.status).toBe('placed')
    expect(byId.get(ids.middle)?.placement).toEqual({ status: 'after' })
  })

  it('refuses a clock offset past two days or a fraction', async () => {
    const { statusId } = await seedRide('bad-offset')
    for (const value of ['172801', '1.5', 'soon']) {
      const response = await callGet(statusId, `?clock_offset_seconds=${value}`)
      expect(response.status).toBe(422)
    }
    const response = await callPost(statusId, {
      clock_offset_seconds: -172_801
    })
    expect(response.status).toBe(422)
  })

  it('is the owner’s alone', async () => {
    const { statusId } = await seedRide('other-actor')
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor2.email }
    })
    expect((await callGet(statusId)).status).toBe(403)
    expect((await callPost(statusId, { clock_offset_seconds: 0 })).status).toBe(
      403
    )
  })

  it('saves each place with the default precision, hidden in a privacy zone, and remembers the camera’s offset', async () => {
    const { statusId, ids } = await seedRide('save')

    const response = await callPost(statusId, { clock_offset_seconds: 0 })
    expect(response.status).toBe(200)
    const json = (await response.json()) as {
      placed: PhotoEntity[]
      skipped: PhotoEntity[]
    }
    expect(json.placed.map((photo) => photo.id).sort()).toEqual(
      [ids.middle, ids.start].sort()
    )
    expect(json.skipped.map((photo) => photo.id)).toEqual([ids.early])

    const medias = await database.getMediaByIdsForAccount({
      mediaIds: Object.values(ids),
      accountId: (await database.getActorFromId({ id: ACTOR1_ID }))!.account!.id
    })
    const details = new Map(medias.map((media) => [media.id, media.details]))
    expect(details.get(ids.middle)).toMatchObject({
      placeLatitude: 52.01,
      placeLongitude: 13,
      placePrecision: 'area'
    })
    expect(details.get(ids.start)?.placePrecision).toBe('hidden')
    expect(details.get(ids.early)?.placeLatitude).toBeNull()
    expect(details.get(ids.placed)).toMatchObject({
      placeLatitude: 1,
      placeLongitude: 2
    })
    expect(getQueue().publish).toHaveBeenCalledTimes(2)

    const gear = await database.getGalleryGear({
      id: cameraId,
      actorId: ACTOR1_ID
    })
    expect(gear?.clockOffsetSeconds).toBe(0)

    // Placed photos are no longer offered; the camera's offset is.
    const after = (await (await callGet(statusId)).json()) as {
      photos: PhotoEntity[]
    }
    expect(after.photos.map((photo) => photo.id)).toEqual([ids.early])
  })

  it('places only the photos the owner saw, and remembers a camera’s offset for the next ride', async () => {
    await database.setGalleryGearClockOffset({
      id: cameraId,
      actorId: ACTOR1_ID,
      clockOffsetSeconds: 60
    })
    const { statusId, ids } = await seedRide('subset')

    const panel = (await (await callGet(statusId)).json()) as {
      clock_offset_seconds: number
      remembered_clock_offset_seconds: number | null
      suggested_clock_offset_seconds: number | null
    }
    expect(panel.remembered_clock_offset_seconds).toBe(60)
    expect(panel.suggested_clock_offset_seconds).toBeNull()
    expect(panel.clock_offset_seconds).toBe(60)

    const response = await callPost(statusId, {
      clock_offset_seconds: -120,
      media_ids: [ids.start]
    })
    const json = (await response.json()) as { placed: PhotoEntity[] }
    expect(json.placed.map((photo) => photo.id)).toEqual([ids.start])

    // The middle photo's camera was not in the batch: its offset stays.
    const gear = await database.getGalleryGear({
      id: cameraId,
      actorId: ACTOR1_ID
    })
    expect(gear?.clockOffsetSeconds).toBe(60)
  })

  it('answers 409 until the ride’s route data is cached', async () => {
    const { statusId } = await seedRide('not-cached', { cached: false })
    const panel = (await (await callGet(statusId)).json()) as {
      track: string
    }
    expect(panel.track).toBe('not_ready')

    const response = await callPost(statusId, { clock_offset_seconds: 0 })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ track: 'not_ready' })
  })
})
