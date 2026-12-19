import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  PRE_PARSED_ROUTE_DATA_VERSION,
  savePreParsedRouteData
} from '@/lib/services/fitness-files/fileRouteDataCache'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_FOLLOWER_URL, ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { loadRidePhotoPins } from './ridePhotoPins'

// The ride heads north from 150 m north of the zone's centre, inside its
// 200 m circle, so the map trims its start until it is 200 m along: past the
// circle's edge.
const ZONE = { latitude: 10 - 0.00135, longitude: 10, hideRadiusMeters: 200 }
// A zone the ride passes through half way: the map still draws the route
// there, but a photo inside the circle is near the place it protects.
const MID_ZONE = { latitude: 10.015, longitude: 10, hideRadiusMeters: 100 }
// The second recording's start, far from the first: a ride north from 150 m
// north of this zone's centre, as the first one starts.
const SECOND_ZONE = {
  latitude: 11 - 0.00135,
  longitude: 11,
  hideRadiusMeters: 200
}
const START = Date.parse('2026-06-01T08:00:00.000Z')
const routeSamples = Array.from({ length: 200 }, (_, index) => ({
  lat: 10 + index * 0.0001,
  lng: 10,
  elapsedSeconds: index * 10,
  timestamp: START + index * 10_000
}))

describe('loadRidePhotoPins', () => {
  const { database, prepare } = createTestDatabase()

  const seedRide = async (
    suffix: string,
    {
      cached = true,
      author = ACTOR1_ID,
      secondRecording
    }: {
      cached?: boolean
      author?: string
      // Another recording of the same activity, not the primary one.
      secondRecording?: typeof routeSamples
    } = {}
  ) => {
    const statusId = `${author}/statuses/photo-pins-${suffix}`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: author,
      text: 'Morning ride',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [ACTOR1_FOLLOWER_URL]
    })
    const recording = async (name: string, samples: typeof routeSamples) => {
      const file = await database.createFitnessFile({
        actorId: author,
        statusId,
        path: `fitness/photo-pins-${suffix}-${name}.fit`,
        fileName: `photo-pins-${suffix}-${name}.fit`,
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 1_024
      })
      await database.updateFitnessFileProcessingStatus(file!.id, 'completed')
      if (cached) {
        await savePreParsedRouteData(database, {
          fitnessFileId: file!.id,
          actorId: author,
          payload: {
            version: PRE_PARSED_ROUTE_DATA_VERSION,
            totalDurationSeconds: 1_990,
            routeSamples: samples
          }
        })
      }
      return file!.id
    }
    await recording('primary', routeSamples)
    if (secondRecording) {
      const id = await recording('second', secondRecording)
      await database.updateFitnessFilePrimary(id, false)
    }

    const photo = async (
      name: string,
      details: Record<string, unknown>,
      { isRouteMap = false, owner = author } = {}
    ) => {
      const media = await database.createMedia({
        actorId: owner,
        original: {
          path: `medias/photo-pins-${suffix}-${name}.jpg`,
          bytes: 1_000,
          mimeType: 'image/jpeg',
          metaData: { width: 100, height: 100 }
        },
        details
      })
      const attachment = await database.createAttachment({
        actorId: author,
        statusId,
        mediaType: 'image/jpeg',
        url: `https://llun.test/medias/${suffix}-${name}.jpg`,
        width: 100,
        height: 100,
        name,
        mediaId: media!.id,
        isRouteMap
      })
      return attachment.id
    }
    const at = (latitude: number, placePrecision: string, longitude = 10) => ({
      placeLatitude: latitude,
      placeLongitude: longitude,
      placePrecision
    })

    const ids = {
      // Half way along, exact: anyone may see it.
      middle: await photo('middle', at(10.01, 'exact')),
      // On the trimmed start, 283 m from the zone's centre: outside the
      // circle, but on the stretch the map hides.
      trimmed: await photo('trimmed', at(10.0012, 'exact')),
      // Inside the circle.
      inside: await photo('inside', at(10.0001, 'exact')),
      midZone: await photo('mid-zone', at(10.015, 'exact')),
      // Not exact.
      area: await photo('area', at(10.01, 'area')),
      hidden: await photo('hidden', at(10.01, 'hidden')),
      // No place at all.
      unplaced: await photo('unplaced', {}),
      // The route map and another account's photo are never pins.
      routeMap: await photo('route-map', at(10.01, 'exact'), {
        isRouteMap: true
      }),
      foreign: await photo('foreign', at(10.01, 'exact'), {
        owner: author === ACTOR2_ID ? ACTOR1_ID : ACTOR2_ID
      })
    }
    return { statusId, ids, photo, at }
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    const existing = await database.getFitnessSettings({
      actorId: ACTOR1_ID,
      serviceType: 'general'
    })
    if (existing) {
      await database.updateFitnessSettings({
        id: existing.id,
        privacyLocations: [ZONE, MID_ZONE, SECOND_ZONE]
      })
    } else {
      await database.createFitnessSettings({
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [ZONE, MID_ZONE, SECOND_ZONE]
      })
    }
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('shows the owner every placed photo of the post', async () => {
    const { statusId, ids } = await seedRide('owner')
    const pins = await loadRidePhotoPins(database, {
      statusId,
      ownerActorId: ACTOR1_ID,
      isOwner: true
    })
    expect(pins.map((pin) => pin.attachmentId).sort()).toEqual(
      [
        ids.middle,
        ids.trimmed,
        ids.inside,
        ids.midZone,
        ids.area,
        ids.hidden
      ].sort()
    )
    expect(pins.find((pin) => pin.attachmentId === ids.area)).toEqual({
      attachmentId: ids.area,
      latitude: 10.01,
      longitude: 10
    })
  })

  it('shows anyone else only exact places away from the privacy zones', async () => {
    const { statusId, ids } = await seedRide('visitor')
    const pins = await loadRidePhotoPins(database, {
      statusId,
      ownerActorId: ACTOR1_ID,
      isOwner: false
    })
    expect(pins).toEqual([
      { attachmentId: ids.middle, latitude: 10.01, longitude: 10 }
    ])
  })

  it('shows anyone else nothing while the ride its zones trim is not cached', async () => {
    const { statusId } = await seedRide('uncached', { cached: false })
    await expect(
      loadRidePhotoPins(database, {
        statusId,
        ownerActorId: ACTOR1_ID,
        isOwner: false
      })
    ).resolves.toEqual([])
    await expect(
      loadRidePhotoPins(database, {
        statusId,
        ownerActorId: ACTOR1_ID,
        isOwner: true
      })
    ).resolves.toHaveLength(6)
  })

  it('hides a place next to the trimmed start, even nearer the first shown sample', async () => {
    const { statusId, photo, at } = await seedRide('edge')
    // Between sample 17 (the last the trim hides) and 18 (the first shown),
    // nearer 18.
    await photo('edge', at(10.00178, 'exact'))
    const pins = await loadRidePhotoPins(database, {
      statusId,
      ownerActorId: ACTOR1_ID,
      isOwner: false
    })
    expect(pins.map((pin) => pin.latitude)).toEqual([10.01])
  })

  it('hides a place on the trimmed start of any recording of the post', async () => {
    const { statusId, photo, at } = await seedRide('two-recordings', {
      secondRecording: routeSamples.map((sample) => ({
        ...sample,
        lat: sample.lat + 1,
        lng: 11
      }))
    })
    // On the second recording's trimmed start, outside its zone's circle,
    // while the first recording's finish (shown) is far away.
    await photo('second-start', at(11.0012, 'exact', 11))
    const pins = await loadRidePhotoPins(database, {
      statusId,
      ownerActorId: ACTOR1_ID,
      isOwner: false
    })
    expect(pins.map((pin) => pin.latitude)).toEqual([10.01])
  })

  it('keeps a place inside one of the gallery’s hidden locations from anyone else', async () => {
    const { statusId } = await seedRide('gallery-hidden')
    await database.updateGallerySettings({
      actorId: ACTOR1_ID,
      hiddenLocations: [
        { latitude: 10.01, longitude: 10, hideRadiusMeters: 200 }
      ]
    })
    try {
      await expect(
        loadRidePhotoPins(database, {
          statusId,
          ownerActorId: ACTOR1_ID,
          isOwner: false
        })
      ).resolves.toEqual([])
    } finally {
      await database.updateGallerySettings({
        actorId: ACTOR1_ID,
        hiddenLocations: []
      })
    }
  })

  it('shows anyone else exact places without route data when no zone is set', async () => {
    // The second actor has no fitness privacy zones.
    const { statusId, ids } = await seedRide('no-zones', {
      author: ACTOR2_ID,
      cached: false
    })
    const pins = await loadRidePhotoPins(database, {
      statusId,
      ownerActorId: ACTOR2_ID,
      isOwner: false
    })
    expect(pins.map((pin) => pin.attachmentId).sort()).toEqual(
      [ids.middle, ids.trimmed, ids.inside, ids.midZone].sort()
    )
  })
})
