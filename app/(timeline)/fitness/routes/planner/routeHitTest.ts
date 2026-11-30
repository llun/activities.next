import type { PlannerPoint } from '@/app/(timeline)/fitness/routes/planner/plannerState'
import { haversineMeters } from '@/lib/fitness/cumulativeDistance'

export type TapTarget =
  | { type: 'marker'; index: number }
  | { type: 'leg'; legIndex: number; point: PlannerPoint }
  | { type: 'map' }

const METERS_PER_DEGREE_LNG = 111_320
const METERS_PER_DEGREE_LAT = 110_540

export const findTapTarget = ({
  tap,
  toleranceMeters,
  markers,
  legs
}: {
  tap: PlannerPoint
  toleranceMeters: number
  markers: PlannerPoint[]
  legs: { points: PlannerPoint[] }[]
}): TapTarget => {
  let markerIndex = -1
  let markerDistance = toleranceMeters
  markers.forEach((marker, index) => {
    const distance = haversineMeters(tap, marker)
    if (distance <= markerDistance) {
      markerIndex = index
      markerDistance = distance
    }
  })
  if (markerIndex >= 0) return { type: 'marker', index: markerIndex }

  // The tap is the origin of a flat local projection, so each segment's
  // distance is a point-to-segment distance from (0, 0), with no allocation.
  const lngScale = Math.cos((tap.lat * Math.PI) / 180) * METERS_PER_DEGREE_LNG
  let bestSquared = toleranceMeters * toleranceMeters
  let bestLeg = -1
  let bestLat = 0
  let bestLng = 0

  for (let legIndex = 0; legIndex < legs.length; legIndex += 1) {
    const points = legs[legIndex].points
    for (let index = 1; index < points.length; index += 1) {
      const from = points[index - 1]
      const to = points[index]
      const ax = (from.lng - tap.lng) * lngScale
      const ay = (from.lat - tap.lat) * METERS_PER_DEGREE_LAT
      const dx = (to.lng - tap.lng) * lngScale - ax
      const dy = (to.lat - tap.lat) * METERS_PER_DEGREE_LAT - ay
      const lengthSquared = dx * dx + dy * dy
      const t =
        lengthSquared === 0
          ? 0
          : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / lengthSquared))
      const px = ax + t * dx
      const py = ay + t * dy
      const squared = px * px + py * py
      if (squared <= bestSquared) {
        bestSquared = squared
        bestLeg = legIndex
        bestLat = from.lat + t * (to.lat - from.lat)
        bestLng = from.lng + t * (to.lng - from.lng)
      }
    }
  }

  if (bestLeg >= 0) {
    return {
      type: 'leg',
      legIndex: bestLeg,
      point: { lat: bestLat, lng: bestLng }
    }
  }
  return { type: 'map' }
}
