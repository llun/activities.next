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

type Slot = { distanceMeters: number; elevationMeters: number | null }

export const buildElevationProfile = (
  doc: PlannedRouteDocument
): ElevationProfilePoint[] => {
  const slots: Slot[] = []
  // Indexes of slots whose elevation is unknown, filled in below.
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

  const known = slots
    .map((slot, index) => (slot.elevationMeters === null ? -1 : index))
    .filter((index) => index >= 0)
  return slots.map((slot, index) => {
    if (slot.elevationMeters !== null) {
      return {
        distanceMeters: slot.distanceMeters,
        elevationMeters: slot.elevationMeters
      }
    }
    const before = known.filter((k) => k < index).pop()
    const after = known.find((k) => k > index)
    const b = before === undefined ? null : slots[before]
    const a = after === undefined ? null : slots[after]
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
  const distances: number[] = []
  for (let d = 0; d < last; d += ELEVATION_RESAMPLE_STEP_METERS) {
    distances.push(d)
  }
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

  const half = (ELEVATION_SMOOTHING_WINDOW - 1) / 2
  return resampled.map((_, index) => {
    const from = Math.max(0, index - half)
    const to = Math.min(resampled.length - 1, index + half)
    let sum = 0
    for (let i = from; i <= to; i += 1) sum += resampled[i]
    return {
      distanceMeters: distances[index],
      elevationMeters: sum / (to - from + 1)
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
