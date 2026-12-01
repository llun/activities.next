import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import {
  PLANNED_ROUTE_LIMITS,
  PLANNED_ROUTE_POLYLINE_PRECISION,
  PLANNED_ROUTE_PREVIEW_PRECISION,
  PlannedRouteDocument,
  PlannedRouteLeg,
  PlannedRouteLegKind,
  PlannedRoutePoint
} from '@/lib/fitness/plannedRoute/types'
import { simplifyPoints } from '@/lib/services/fitness-files/simplifyRoute'
import { decodePolyline, encodePolyline } from '@/lib/utils/polyline'

// `maxPoints` lets a caller that is counting a whole route stop a leg at what
// is left of its budget, before the rest of the line is decoded.
export const decodeLeg = (
  leg: PlannedRouteLeg,
  maxPoints: number = PLANNED_ROUTE_LIMITS.maxLegPoints
): PlannedRoutePoint[] | null => {
  const points = decodePolyline(
    leg.line,
    PLANNED_ROUTE_POLYLINE_PRECISION,
    Math.min(maxPoints, PLANNED_ROUTE_LIMITS.maxLegPoints)
  )
  if (!points || points.length < 2) return null
  if (leg.elevation && leg.elevation.length !== points.length) return null
  return points.map((point, index) => ({
    ...point,
    elevation: leg.elevation ? leg.elevation[index] : null
  }))
}

/** Elevation is kept to 0.1 m: finer than any terrain model it comes from. */
export const roundToTenth = (value: number): number =>
  Math.round(value * 10) / 10

export const encodeLeg = (
  kind: PlannedRouteLegKind,
  points: PlannedRoutePoint[]
): PlannedRouteLeg => ({
  kind,
  line: encodePolyline(points, PLANNED_ROUTE_POLYLINE_PRECISION),
  elevation: points.every((point) => Number.isFinite(point.elevation))
    ? points.map((point) => roundToTenth(point.elevation as number))
    : null
})

export const getPointsDistanceMeters = (
  points: { lat: number; lng: number }[]
): number => {
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    total += haversineMeters(points[index - 1], points[index])
  }
  return total
}

export const getLegDistanceMeters = (leg: PlannedRouteLeg): number => {
  const points = decodeLeg(leg)
  return points ? getPointsDistanceMeters(points) : 0
}

const SAME_VERTEX_DEGREES = 1e-6

export const getRoutePoints = (
  doc: PlannedRouteDocument
): PlannedRoutePoint[] => {
  const route: PlannedRoutePoint[] = []
  for (const leg of doc.legs) {
    const points = decodeLeg(leg)
    if (!points) continue
    const last = route[route.length - 1]
    const shared =
      last &&
      Math.abs(last.lat - points[0].lat) <= SAME_VERTEX_DEGREES &&
      Math.abs(last.lng - points[0].lng) <= SAME_VERTEX_DEGREES
    route.push(...(shared ? points.slice(1) : points))
  }
  return route
}

export const getRouteDistanceMeters = (doc: PlannedRouteDocument): number =>
  doc.legs.reduce((sum, leg) => sum + getLegDistanceMeters(leg), 0)

export const buildPreviewPolyline = (doc: PlannedRouteDocument): string => {
  const points = getRoutePoints(doc).map(({ lat, lng }) => ({ lat, lng }))
  if (points.length < 2) return ''
  const max = PLANNED_ROUTE_LIMITS.maxPreviewPoints

  let result = points
  let tolerance = 10
  for (let pass = 0; pass < 12 && result.length > max; pass += 1) {
    result = simplifyPoints(points, tolerance)
    tolerance *= 2
  }
  if (result.length > max) {
    const source = result
    result = Array.from(
      { length: max },
      (_, index) =>
        source[Math.round((index * (source.length - 1)) / (max - 1))]
    )
  }
  return encodePolyline(result, PLANNED_ROUTE_PREVIEW_PRECISION)
}

export const decodePreviewPolyline = (
  preview: string
): { lat: number; lng: number }[] =>
  decodePolyline(preview, PLANNED_ROUTE_PREVIEW_PRECISION) ?? []
