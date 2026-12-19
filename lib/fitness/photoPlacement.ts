/**
 * Places a camera photo on a ride from the time it was taken: the photo is
 * put where the ride's GPS track was at that instant. The activity page's
 * placing panel previews with it over the track it shows, and the save route
 * writes with it over the cached track, so the two agree.
 * Dependency-free: the browser and the server both import it.
 */
import { cumulativeDistances } from '@/lib/fitness/cumulativeDistance'
import type { Attachment } from '@/lib/types/domain/attachment'

export interface PhotoPlacementSample {
  lat: number
  lng: number
  elapsedSeconds: number
  // Epoch milliseconds; a sample without one cannot place a photo.
  timestamp?: number
  distanceMeters?: number
  // Inside one of the owner's privacy zones at the ride's start or finish.
  isHiddenByPrivacy?: boolean
}

// A photo this close before the first sample or after the last is still
// placed, at that end: a rider takes a picture just before pressing start.
export const PHOTO_PLACEMENT_EDGE_TOLERANCE_MS = 2 * 60 * 1000

// Between two samples further apart than this the recorder was paused (or
// lost the signal), and the rider stood where the earlier one was, or came
// back where the later one is: the photo goes to the nearer of the two
// rather than to a point between them that nobody passed through.
export const PHOTO_PLACEMENT_MAX_INTERPOLATION_GAP_MS = 60 * 1000

// The clock offset a camera may be set to: two days either way covers every
// time zone and a clock that was never set.
export const MAX_CLOCK_OFFSET_SECONDS = 48 * 60 * 60

export type PhotoPlacement =
  | {
      status: 'placed'
      latitude: number
      longitude: number
      // Along the ride from its first sample, when the track has distances.
      distanceMeters: number | null
      // The photo's corrected time (epoch milliseconds).
      at: number
      isHiddenByPrivacy: boolean
    }
  | { status: 'before'; at: number }
  | { status: 'after'; at: number }
  // The track has no times, or the photo has none.
  | { status: 'unknown' }

export interface PhotoPlacementTrack {
  samples: PhotoPlacementSample[]
  distances: number[] | null
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

/**
 * The timed samples of a track, in time order, with the distance at each.
 * Build it once per ride and place every photo against it.
 */
export const toPhotoPlacementTrack = (
  samples: ReadonlyArray<PhotoPlacementSample>
): PhotoPlacementTrack => {
  const timed = samples
    .filter(
      (sample) =>
        isFiniteNumber(sample.timestamp) &&
        isFiniteNumber(sample.lat) &&
        isFiniteNumber(sample.lng)
    )
    .sort((a, b) => (a.timestamp as number) - (b.timestamp as number))
  return { samples: timed, distances: cumulativeDistances(timed) }
}

const round5 = (value: number) => Math.round(value * 1e5) / 1e5

const at = (
  track: PhotoPlacementTrack,
  index: number,
  time: number
): PhotoPlacement => {
  const sample = track.samples[index]
  return {
    status: 'placed',
    latitude: round5(sample.lat),
    longitude: round5(sample.lng),
    distanceMeters: track.distances ? track.distances[index] : null,
    at: time,
    isHiddenByPrivacy: Boolean(sample.isHiddenByPrivacy)
  }
}

/**
 * Where the ride was when a photo was taken. `takenAt` is the photo's stored
 * time (epoch milliseconds); `clockOffsetSeconds` is added to it, so a camera
 * three minutes behind takes +180.
 */
export const placePhotoOnTrack = (
  track: PhotoPlacementTrack,
  takenAt: number | null | undefined,
  clockOffsetSeconds: number
): PhotoPlacement => {
  const { samples } = track
  if (!isFiniteNumber(takenAt) || samples.length === 0) {
    return { status: 'unknown' }
  }
  const time = takenAt + clockOffsetSeconds * 1000
  const first = samples[0].timestamp as number
  const last = samples[samples.length - 1].timestamp as number
  if (time < first) {
    return time >= first - PHOTO_PLACEMENT_EDGE_TOLERANCE_MS
      ? at(track, 0, time)
      : { status: 'before', at: time }
  }
  if (time > last) {
    return time <= last + PHOTO_PLACEMENT_EDGE_TOLERANCE_MS
      ? at(track, samples.length - 1, time)
      : { status: 'after', at: time }
  }

  // The last sample at or before the photo.
  let low = 0
  let high = samples.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((samples[middle].timestamp as number) <= time) low = middle
    else high = middle - 1
  }
  const before = samples[low]
  const beforeTime = before.timestamp as number
  if (beforeTime === time || low === samples.length - 1) {
    return at(track, low, time)
  }
  const after = samples[low + 1]
  const afterTime = after.timestamp as number
  const span = afterTime - beforeTime
  if (span > PHOTO_PLACEMENT_MAX_INTERPOLATION_GAP_MS) {
    return at(
      track,
      time - beforeTime <= afterTime - time ? low : low + 1,
      time
    )
  }

  const ratio = span > 0 ? (time - beforeTime) / span : 0
  const lerp = (from: number, to: number) => from + (to - from) * ratio
  const distances = track.distances
  return {
    status: 'placed',
    latitude: round5(lerp(before.lat, after.lat)),
    longitude: round5(lerp(before.lng, after.lng)),
    distanceMeters: distances ? lerp(distances[low], distances[low + 1]) : null,
    at: time,
    // A point between a hidden sample and a visible one is at the zone's
    // edge: hide it, as the trimmed route does not reach it.
    isHiddenByPrivacy: Boolean(
      before.isHiddenByPrivacy || after.isHiddenByPrivacy
    )
  }
}

/** Whether a clock offset is one the panel and the save route accept. */
export const isClockOffsetSeconds = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  Math.abs(value) <= MAX_CLOCK_OFFSET_SECONDS

/**
 * The post's own photos, the only ones a ride places: images with a media
 * row, never the route map.
 */
export const isPlaceablePhoto = (
  attachment: Pick<Attachment, 'mediaId' | 'isRouteMap' | 'mediaType'>
) =>
  Boolean(attachment.mediaId) &&
  !attachment.isRouteMap &&
  attachment.mediaType.startsWith('image/')
