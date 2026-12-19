import type { Database } from '@/lib/database/types'
import { toPhotoPlacementTrack } from '@/lib/fitness/photoPlacement'

import {
  type RidePhotoCandidate,
  getMajorityCameraId,
  placeRidePhotos,
  saveRidePhotoPlaces,
  suggestClockOffsetSeconds
} from './ridePhotoPlaces'

vi.mock('@/lib/services/gallery/lookups/publishLookups', () => ({
  publishPlaceLookup: vi.fn()
}))

const START = Date.parse('2026-06-01T08:00:00.000Z')
// One hour, a sample a minute, heading east.
const track = toPhotoPlacementTrack(
  Array.from({ length: 61 }, (_, index) => ({
    lat: 46,
    lng: 14 + index * 0.001,
    elapsedSeconds: index * 60,
    timestamp: START + index * 60_000
  }))
)
const photo = (name: string, takenAt: number): RidePhotoCandidate => ({
  mediaId: name,
  attachmentId: `${name}-attachment`,
  previewUrl: `https://llun.test/${name}.jpg`,
  takenAt,
  cameraGearId: null,
  placePrecision: null
})

describe('suggestClockOffsetSeconds', () => {
  it('finds the whole-hour shift of a camera kept in local time', () => {
    // A camera two hours ahead of UTC with no EXIF offset: its times read
    // two hours late.
    const photos = [10, 20, 30].map((minute) =>
      photo(`p${minute}`, START + 2 * 3_600_000 + minute * 60_000)
    )
    expect(suggestClockOffsetSeconds({ photos, track })).toBe(-7_200)
  })

  it('prefers no shift when it already places the most photos', () => {
    const photos = [photo('a', START + 600_000), photo('b', START + 900_000)]
    expect(suggestClockOffsetSeconds({ photos, track })).toBe(0)
  })

  it('answers null when no shift within 14 hours reaches the ride', () => {
    const photos = [photo('far', START - 3 * 24 * 3_600_000)]
    expect(suggestClockOffsetSeconds({ photos, track })).toBeNull()
    expect(suggestClockOffsetSeconds({ photos, track: null })).toBeNull()
  })
})

describe('placeRidePhotos', () => {
  it('hides a place inside a privacy zone the route passes through', () => {
    // The zone sits on the middle of the ride, which the map still shows
    // (zones only trim a route's start and finish), but a photo there is
    // still near the place the zone protects.
    const [placed] = placeRidePhotos(
      {
        photos: [photo('mid', START + 30 * 60_000)],
        track,
        privacyLocations: [{ lat: 46, lng: 14.03, radiusMeters: 200 }]
      },
      0
    )
    expect(placed.placement).toMatchObject({
      status: 'placed',
      isHiddenByPrivacy: true
    })
  })

  it('answers unknown for every photo without a track', () => {
    const results = placeRidePhotos(
      { photos: [photo('a', START)], track: null, privacyLocations: [] },
      0
    )
    expect(results[0].placement).toEqual({ status: 'unknown' })
  })
})

describe('getMajorityCameraId', () => {
  const taken = (...cameras: Array<string | null>) =>
    cameras.map((cameraGearId) => ({ cameraGearId }))

  it('picks the camera most photos came from', () => {
    expect(getMajorityCameraId(taken('a', null, 'b', 'b'))).toBe('b')
  })

  it('picks the first photo’s camera on a tie', () => {
    expect(getMajorityCameraId(taken('a', 'b', 'b', 'a'))).toBe('a')
    expect(getMajorityCameraId(taken(null, 'b', 'a'))).toBe('b')
  })

  it('answers null when no photo names a camera', () => {
    expect(getMajorityCameraId(taken(null, null))).toBeNull()
    expect(getMajorityCameraId([])).toBeNull()
  })
})

describe('saveRidePhotoPlaces', () => {
  it('keeps the camera offset when writing a place fails', async () => {
    const setGalleryGearClockOffset = vi.fn().mockResolvedValue(undefined)
    const database = {
      getGallerySettings: vi
        .fn()
        .mockResolvedValue({ defaultPlacePrecision: 'area' }),
      setGalleryGearClockOffset,
      updateMedia: vi.fn().mockRejectedValue(new Error('database down'))
    } as unknown as Database

    await expect(
      saveRidePhotoPlaces(database, {
        places: {
          trackState: 'ready',
          photos: [
            { ...photo('mid', START + 30 * 60_000), cameraGearId: 'camera' }
          ],
          rememberedClockOffsetSeconds: null,
          track,
          privacyLocations: []
        },
        clockOffsetSeconds: -180,
        actorId: 'actor',
        accountId: 'account'
      })
    ).rejects.toThrow('database down')
    expect(setGalleryGearClockOffset).toHaveBeenCalledWith({
      id: 'camera',
      actorId: 'actor',
      clockOffsetSeconds: -180
    })
  })
})
