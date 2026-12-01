import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import {
  decodeLeg,
  getLegDistanceMeters
} from '@/lib/fitness/plannedRoute/geometry'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

export interface ElevationProfilePoint {
  distanceMeters: number
  elevationMeters: number
}

export const ELEVATION_RESAMPLE_STEP_METERS = 30
export const ELEVATION_SMOOTHING_WINDOW = 13
export const ELEVATION_HYSTERESIS_METERS = 2
// More than a route of the longest allowed distance needs at 30 m a step.
const MAX_RESAMPLE_STEPS = 100_000

type Slot = { distanceMeters: number; elevationMeters: number | null }

export const buildElevationProfile = (
  doc: PlannedRouteDocument
): ElevationProfilePoint[] => {
  const slots: Slot[] = []
  let distance = 0
  let anyKnown = false
  for (const leg of doc.legs) {
    const points = decodeLeg(leg)
    if (!points) continue
    if (leg.elevation) {
      anyKnown = true
      let along = distance
      points.forEach((point, index) => {
        if (index > 0) along += haversineMeters(points[index - 1], point)
        slots.push({ distanceMeters: along, elevationMeters: point.elevation })
      })
      distance = along
    } else {
      const start = distance
      distance += getLegDistanceMeters(leg)
      slots.push(
        { distanceMeters: start, elevationMeters: null },
        { distanceMeters: distance, elevationMeters: null }
      )
    }
  }
  if (!anyKnown) return []

  // A slot without elevation ramps between its nearest known neighbours, or
  // stays level with the only one it has. One pass in each direction finds
  // them, so a route of many short legs is filled in linear time.
  const nextKnown = new Array<number>(slots.length)
  let next = -1
  for (let index = slots.length - 1; index >= 0; index -= 1) {
    if (slots[index].elevationMeters !== null) next = index
    nextKnown[index] = next
  }
  let previous = -1
  return slots.map((slot, index) => {
    if (slot.elevationMeters !== null) {
      previous = index
      return {
        distanceMeters: slot.distanceMeters,
        elevationMeters: slot.elevationMeters
      }
    }
    const b = previous < 0 ? null : slots[previous]
    const a = nextKnown[index] < 0 ? null : slots[nextKnown[index]]
    let elevationMeters: number
    if (b && a) {
      const span = a.distanceMeters - b.distanceMeters
      const t = span > 0 ? (slot.distanceMeters - b.distanceMeters) / span : 0
      elevationMeters =
        (b.elevationMeters as number) +
        t * ((a.elevationMeters as number) - (b.elevationMeters as number))
    } else {
      elevationMeters = ((b ?? a) as Slot).elevationMeters as number
    }
    return { distanceMeters: slot.distanceMeters, elevationMeters }
  })
}

export const getSmoothedElevationProfile = (
  profile: ElevationProfilePoint[]
): ElevationProfilePoint[] => {
  if (profile.length <= 1) return profile
  const last = profile[profile.length - 1].distanceMeters
  // A longer profile than any route may have (a line nothing has validated
  // yet) is resampled more coarsely, not without end.
  const step = Math.max(
    ELEVATION_RESAMPLE_STEP_METERS,
    last / MAX_RESAMPLE_STEPS
  )
  const distances: number[] = []
  for (let d = 0; d < last; d += step) distances.push(d)
  distances.push(last)

  let cursor = 0
  const resampled = distances.map((d) => {
    while (
      cursor < profile.length - 2 &&
      profile[cursor + 1].distanceMeters < d
    ) {
      cursor += 1
    }
    const a = profile[cursor]
    const b = profile[cursor + 1]
    const span = b.distanceMeters - a.distanceMeters
    const t =
      span > 0 ? Math.min(1, Math.max(0, (d - a.distanceMeters) / span)) : 1
    return a.elevationMeters + t * (b.elevationMeters - a.elevationMeters)
  })

  const widest = (ELEVATION_SMOOTHING_WINDOW - 1) / 2
  return resampled.map((_, index) => {
    // The window stays centred and shrinks towards the ends, which keeps the
    // first and last elevations: cutting it off there instead would flatten
    // a climb that the route starts or ends on.
    const half = Math.min(widest, index, resampled.length - 1 - index)
    let sum = 0
    for (let i = index - half; i <= index + half; i += 1) sum += resampled[i]
    return {
      distanceMeters: distances[index],
      elevationMeters: sum / (2 * half + 1)
    }
  })
}

export const getElevationGainLoss = (
  profile: ElevationProfilePoint[]
): { gainMeters: number; lossMeters: number } | null => {
  if (profile.length < 2) return null
  const smoothed = getSmoothedElevationProfile(profile)
  let reference = smoothed[0].elevationMeters
  let gainMeters = 0
  let lossMeters = 0
  for (const { elevationMeters } of smoothed) {
    const diff = elevationMeters - reference
    if (diff >= ELEVATION_HYSTERESIS_METERS) {
      gainMeters += diff
      reference = elevationMeters
    } else if (diff <= -ELEVATION_HYSTERESIS_METERS) {
      lossMeters -= diff
      reference = elevationMeters
    }
  }
  return { gainMeters, lossMeters }
}
