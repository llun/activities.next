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
const START = Date.parse('2026-06-01T08:00:00.000Z')
const routeSamples = Array.from({ length: 200 }, (_, index) => ({
  lat: 10 + index * 0.0001,
  lng: 10,
  elapsedSeconds: index * 10,
  timestamp: START + index * 10_000
}))

describe('loadRidePhotoPins', () => {
  const { database, prepare } = createTestDatabase()

  const seedRide = async (suffix: string, { cached = true } = {}) => {
    const statusId = `${ACTOR1_ID}/statuses/photo-pins-${suffix}`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'Morning ride',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [ACTOR1_FOLLOWER_URL]
    })
    const file = await database.createFitnessFile({
      actorId: ACTOR1_ID,
      statusId,
      path: `fitness/photo-pins-${suffix}.fit`,
      fileName: `photo-pins-${suffix}.fit`,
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
      { isRouteMap = false, owner = ACTOR1_ID } = {}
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
        actorId: ACTOR1_ID,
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
    const at = (latitude: number, placePrecision: string) => ({
      placeLatitude: latitude,
      placeLongitude: 10,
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
        owner: ACTOR2_ID
      })
    }
    return { statusId, ids }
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
        privacyLocations: [ZONE, MID_ZONE]
      })
    } else {
      await database.createFitnessSettings({
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [ZONE, MID_ZONE]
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
})
