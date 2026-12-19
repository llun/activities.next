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
import { ACTOR2_ID, seedActor2 } from '@/lib/stub/seed/actor2'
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
// A second ride starts 150 m north of this zone's centre, inside its circle:
// the map trims the start until the ride is 200 m along, well past the edge.
const OFF_CENTRE_ZONE = {
  latitude: 10 - 0.00135,
  longitude: 10,
  hideRadiusMeters: 200
}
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

  // Each ride gets its own camera, so no test sees an offset another saved.
  const seedRide = async (
    suffix: string,
    {
      cached = true,
      withRide = true,
      samples = routeSamples
    }: {
      cached?: boolean
      withRide?: boolean
      samples?: Array<Record<string, number>>
    } = {}
  ) => {
    const cameraId = (
      await database.createGalleryGear({
        actorId: ACTOR1_ID,
        kind: 'camera',
        name: `Photo places camera ${suffix}`
      })
    ).id
    const statusId = `${ACTOR1_ID}/statuses/photo-places-${suffix}`
    const status = await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'Morning ride',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [ACTOR1_FOLLOWER_URL]
    })
    if (withRide) {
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
            routeSamples: samples as typeof routeSamples
          }
        })
      }
    }

    const photo = async (
      name: string,
      details: Record<string, unknown>,
      attachment: { isRouteMap?: boolean } = {},
      owner = ACTOR1_ID
    ) => {
      const media = await database.createMedia({
        actorId: owner,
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
      ),
      // Another account's photo on the post: never offered or written.
      foreign: await photo(
        'foreign',
        { takenAt: RIDE_START + 700_000 },
        {},
        ACTOR2_ID
      )
    }
    return { statusId: status.id, ids, cameraId }
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database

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
        privacyLocations: [ZONE, OFF_CENTRE_ZONE]
      })
    } else {
      await database.createFitnessSettings({
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [ZONE, OFF_CENTRE_ZONE]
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

  const accountId = async () =>
    (await database.getActorFromId({ id: ACTOR1_ID }))!.account!.id
  const readDetails = async (ids: Record<string, string>) => {
    const medias = await database.getMediaByIdsForAccount({
      mediaIds: Object.values(ids),
      accountId: await accountId()
    })
    return new Map(medias.map((media) => [media.id, media.details]))
  }

  it('offers the post’s unplaced, timed photos, each placed on the ride, and writes nothing', async () => {
    const { statusId, ids, cameraId } = await seedRide('get')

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

    // A preview only.
    expect(getQueue().publish).not.toHaveBeenCalled()
    const details = await readDetails(ids)
    expect(details.get(ids.middle)?.placeLatitude).toBeNull()
    expect(details.get(ids.start)?.placeLatitude).toBeNull()
    const gear = await database.getGalleryGear({
      id: cameraId,
      actorId: ACTOR1_ID
    })
    expect(gear?.clockOffsetSeconds).toBeUndefined()
  })

  it('places the photos at the asked clock offset', async () => {
    const { statusId, ids } = await seedRide('get-offset')

    // Two hours later: the early photo lands at the ride's start, and the
    // middle photo after the ride.
    const response = await callGet(statusId, '?clock_offset_seconds=7200')
    const json = (await response.json()) as {
      clock_offset_seconds: number
      photos: PhotoEntity[]
    }
    expect(json.clock_offset_seconds).toBe(7_200)
    const byId = new Map(json.photos.map((photo) => [photo.id, photo]))
    expect(byId.get(ids.early)?.placement.status).toBe('placed')
    expect(byId.get(ids.middle)?.placement).toEqual({ status: 'after' })
  })

  it('refuses a clock offset that is not a whole number within two days', async () => {
    const { statusId, cameraId } = await seedRide('bad-offset')
    for (const value of ['172801', '1.5', 'soon', '', '%20', '0x10']) {
      const response = await callGet(statusId, `?clock_offset_seconds=${value}`)
      expect(response.status).toBe(422)
    }
    for (const value of [-172_801, 1.5, null, '', '60', true, [5]]) {
      const response = await callPost(statusId, {
        clock_offset_seconds: value
      })
      expect(response.status).toBe(422)
    }
    expect(getQueue().publish).not.toHaveBeenCalled()
    const gear = await database.getGalleryGear({
      id: cameraId,
      actorId: ACTOR1_ID
    })
    expect(gear?.clockOffsetSeconds).toBeUndefined()
  })

  it('answers 404 to anyone but the owner, as for a missing post', async () => {
    const { statusId } = await seedRide('other-actor')
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor2.email }
    })
    expect((await callGet(statusId)).status).toBe(404)
    expect((await callPost(statusId, { clock_offset_seconds: 0 })).status).toBe(
      404
    )

    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    const missing = `${ACTOR1_ID}/statuses/photo-places-missing`
    expect((await callGet(missing)).status).toBe(404)
  })

  it('saves each place with the default precision, hidden in a privacy zone, and remembers the camera’s offset', async () => {
    const { statusId, ids, cameraId } = await seedRide('save')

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

    const details = await readDetails(ids)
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
    expect(details.get(ids.routeMap)?.placeLatitude).toBeNull()
    // Another account's photo is not even read.
    expect(details.has(ids.foreign)).toBe(false)
    expect(getQueue().publish).toHaveBeenCalledTimes(2)

    const gear = await database.getGalleryGear({
      id: cameraId,
      actorId: ACTOR1_ID
    })
    expect(gear?.clockOffsetSeconds).toBe(0)

    // Placed photos are no longer offered.
    const after = (await (await callGet(statusId)).json()) as {
      photos: PhotoEntity[]
    }
    expect(after.photos.map((photo) => photo.id)).toEqual([ids.early])
  })

  it('keeps a stricter precision the photo already had', async () => {
    const { statusId, ids } = await seedRide('stricter')
    // A typed place name saved as `country`, with no coordinates.
    await database.updateMedia({
      mediaId: ids.middle,
      accountId: await accountId(),
      details: { placeName: 'Near home', placePrecision: 'country' }
    })

    await callPost(statusId, { clock_offset_seconds: 0 })
    const details = await readDetails(ids)
    expect(details.get(ids.middle)).toMatchObject({
      placeLatitude: 52.01,
      placePrecision: 'country'
    })
  })

  it('places only the photos the owner saw, by media or attachment id', async () => {
    const { statusId, ids, cameraId } = await seedRide('subset')
    await database.setGalleryGearClockOffset({
      id: cameraId,
      actorId: ACTOR1_ID,
      clockOffsetSeconds: 60
    })

    const panel = (await (await callGet(statusId)).json()) as {
      clock_offset_seconds: number
      remembered_clock_offset_seconds: number | null
      suggested_clock_offset_seconds: number | null
      photos: Array<PhotoEntity & { attachment_id: string }>
    }
    expect(panel.remembered_clock_offset_seconds).toBe(60)
    expect(panel.suggested_clock_offset_seconds).toBeNull()
    expect(panel.clock_offset_seconds).toBe(60)

    // Ids the panel never offered are ignored.
    const ignored = await callPost(statusId, {
      clock_offset_seconds: 0,
      media_ids: [ids.placed, ids.routeMap, ids.foreign, ids.untimed, 'nope']
    })
    expect(await ignored.json()).toMatchObject({ placed: [], skipped: [] })
    expect(getQueue().publish).not.toHaveBeenCalled()

    const start = panel.photos.find((photo) => photo.id === ids.start)!
    const response = await callPost(statusId, {
      clock_offset_seconds: -120,
      media_ids: [start.attachment_id]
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

  it('remembers the offset of the camera most photos came from', async () => {
    const { statusId, ids, cameraId } = await seedRide('two-cameras')
    const other = (
      await database.createGalleryGear({
        actorId: ACTOR1_ID,
        kind: 'camera',
        name: 'Photo places second camera'
      })
    ).id
    await database.setGalleryGearClockOffset({
      id: other,
      actorId: ACTOR1_ID,
      clockOffsetSeconds: -3_600
    })
    // Two photos from the camera with no offset, one from the other.
    for (const [mediaId, gearId] of [
      [ids.early, cameraId],
      [ids.start, other]
    ]) {
      await database.updateMedia({
        mediaId,
        accountId: await accountId(),
        details: { cameraGearId: gearId }
      })
    }

    const panel = (await (await callGet(statusId)).json()) as {
      remembered_clock_offset_seconds: number | null
      suggested_clock_offset_seconds: number | null
    }
    expect(panel.remembered_clock_offset_seconds).toBeNull()
    expect(panel.suggested_clock_offset_seconds).toBe(0)
  })

  it('hides a photo on the trimmed start of a ride even outside the zone’s circle', async () => {
    const { statusId, ids } = await seedRide('off-centre', {
      samples: routeSamples.map((sample, index) => ({
        ...sample,
        lat: 10 + index * 0.0001,
        lng: 10
      }))
    })
    // Two minutes in: about 133 m along, 283 m from the zone's centre.
    await database.updateMedia({
      mediaId: ids.early,
      accountId: await accountId(),
      details: { takenAt: RIDE_START + 120_000 }
    })

    const panel = (await (await callGet(statusId)).json()) as {
      photos: PhotoEntity[]
    }
    expect(
      panel.photos.find((photo) => photo.id === ids.early)?.placement
    ).toMatchObject({
      status: 'placed',
      latitude: 10.0012,
      hidden_by_privacy: true
    })

    await callPost(statusId, { clock_offset_seconds: 0 })
    const details = await readDetails(ids)
    expect(details.get(ids.early)).toMatchObject({
      placeLatitude: 10.0012,
      placePrecision: 'hidden'
    })
    // Half way along is outside the trimmed start: the default applies.
    expect(details.get(ids.middle)?.placePrecision).toBe('area')
  })

  it('answers 409 while the ride cannot place photos', async () => {
    const cases = [
      ['not_ready', await seedRide('not-cached', { cached: false })],
      ['no_ride', await seedRide('no-ride', { withRide: false })],
      [
        'no_timestamps',
        await seedRide('untimed-track', {
          samples: routeSamples.map(
            ({ timestamp: _timestamp, ...rest }) => rest
          )
        })
      ]
    ] as const
    for (const [track, { statusId }] of cases) {
      const panel = (await (await callGet(statusId)).json()) as {
        track: string
        photos: PhotoEntity[]
      }
      expect(panel.track).toBe(track)
      expect(
        panel.photos.every((photo) => photo.placement.status === 'unknown')
      ).toBe(true)

      const response = await callPost(statusId, { clock_offset_seconds: 0 })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ track })
    }
    expect(getQueue().publish).not.toHaveBeenCalled()
  })
})
