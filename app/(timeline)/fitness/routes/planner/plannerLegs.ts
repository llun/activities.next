import type {
  PlannerLeg,
  PlannerPoint,
  PlannerRoute
} from '@/app/(timeline)/fitness/routes/planner/plannerState'
import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import { decodeLeg, encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import type {
  PlannedRouteDocument,
  PlannedRouteLeg,
  PlannedRoutePoint,
  PlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'

export type SnapEntry =
  | { status: 'ready'; points: PlannedRoutePoint[] }
  | { status: 'failed'; reason: 'no-route' | 'unavailable' }

export interface PlannerGeometry {
  snaps: ReadonlyMap<string, SnapEntry>
  files: ReadonlyMap<string, PlannedRoutePoint[]>
}

export interface ResolvedLeg {
  state: 'ready' | 'pending' | 'failed' | 'straight' | 'file'
  /** At least 2 points. */
  points: PlannedRoutePoint[]
}

const fixed = (value: number) => value.toFixed(6)

export const getSnapKey = (
  sport: PlannedRouteSport,
  from: PlannerPoint,
  to: PlannerPoint
) =>
  `${sport}|${fixed(from.lat)},${fixed(from.lng)}|${fixed(to.lat)},${fixed(to.lng)}`

const endpoint = (point: PlannerPoint): PlannedRoutePoint => ({
  lat: point.lat,
  lng: point.lng,
  elevation: null
})

const legEnds = (route: PlannerRoute, index: number) => [
  endpoint(route.points[index]),
  endpoint(route.points[index + 1])
]

export const resolveLegs = (
  route: PlannerRoute,
  geometry: PlannerGeometry
): ResolvedLeg[] =>
  route.legs.map((leg, index): ResolvedLeg => {
    if (leg.kind === 'file') {
      const stored = geometry.files.get(leg.id)
      if (stored && stored.length >= 2) {
        return {
          state: 'file',
          points: leg.reversed ? [...stored].reverse() : stored
        }
      }
      return { state: 'straight', points: legEnds(route, index) }
    }
    if (leg.kind === 'straight') {
      return { state: 'straight', points: legEnds(route, index) }
    }
    const entry = geometry.snaps.get(
      getSnapKey(route.sport, route.points[index], route.points[index + 1])
    )
    if (entry?.status === 'ready') {
      return { state: 'ready', points: entry.points }
    }
    return {
      state: entry ? 'failed' : 'pending',
      points: legEnds(route, index)
    }
  })

export const getMissingSnapRuns = (
  route: PlannerRoute,
  geometry: PlannerGeometry,
  inFlight: ReadonlySet<string>,
  maxPoints = 20
): { points: PlannerPoint[]; keys: string[] }[] => {
  const runs: { points: PlannerPoint[]; keys: string[] }[] = []
  let current: { points: PlannerPoint[]; keys: string[] } | null = null
  // A run of n legs has n + 1 points.
  const maxLegs = Math.max(maxPoints - 1, 1)

  route.legs.forEach((leg, index) => {
    const key = getSnapKey(
      route.sport,
      route.points[index],
      route.points[index + 1]
    )
    const missing =
      leg.kind === 'snapped' && !geometry.snaps.has(key) && !inFlight.has(key)
    if (!missing) {
      current = null
      return
    }
    if (!current || current.keys.length >= maxLegs) {
      current = { points: [route.points[index]], keys: [] }
      runs.push(current)
    }
    current.points.push(route.points[index + 1])
    current.keys.push(key)
  })
  return runs
}

export const getDisplayPoints = (
  route: PlannerRoute,
  resolved: ResolvedLeg[]
): PlannerPoint[] => {
  const drawn = (leg: ResolvedLeg | undefined) =>
    leg?.state === 'ready' || leg?.state === 'file' ? leg : null
  return route.points.map((point, index) => {
    const outgoing = drawn(resolved[index])
    if (outgoing) return outgoing.points[0]
    const incoming = drawn(resolved[index - 1])
    if (incoming) return incoming.points[incoming.points.length - 1]
    return point
  })
}

export const buildRouteDocument = (
  route: PlannerRoute,
  resolved: ResolvedLeg[]
): PlannedRouteDocument | null => {
  if (route.points.length < 2) return null
  if (resolved.some((leg) => leg.state === 'pending')) return null
  return {
    version: 1,
    waypoints: route.points.map(({ lat, lng }) => ({ lat, lng })),
    legs: resolved.map((leg) =>
      encodeLeg(
        leg.state === 'ready'
          ? 'snapped'
          : leg.state === 'file'
            ? 'file'
            : 'straight',
        leg.points
      )
    )
  }
}

export const loadRouteDocument = (
  doc: PlannedRouteDocument,
  sport: PlannedRouteSport
): {
  route: PlannerRoute
  snaps: Map<string, SnapEntry>
  files: Map<string, PlannedRoutePoint[]>
} | null => {
  const { waypoints } = doc
  if (waypoints.length < 2 || doc.legs.length !== waypoints.length - 1) {
    return null
  }
  const snaps = new Map<string, SnapEntry>()
  const files = new Map<string, PlannedRoutePoint[]>()
  const legs: PlannerLeg[] = []

  for (let index = 0; index < doc.legs.length; index += 1) {
    const stored: PlannedRouteLeg = doc.legs[index]
    const points = decodeLeg(stored)
    if (!points) return null
    if (stored.kind === 'snapped') {
      snaps.set(getSnapKey(sport, waypoints[index], waypoints[index + 1]), {
        status: 'ready',
        points
      })
      legs.push({ kind: 'snapped' })
    } else if (stored.kind === 'file') {
      const id = `saved-${index}`
      files.set(id, points)
      legs.push({ kind: 'file', id, reversed: false })
    } else {
      legs.push({ kind: 'straight' })
    }
  }

  return {
    route: {
      sport,
      points: waypoints.map(({ lat, lng }) => ({ lat, lng })),
      legs
    },
    snaps,
    files
  }
}

export const splitLegPoints = (
  points: PlannedRoutePoint[],
  at: PlannerPoint
): { before: PlannedRoutePoint[]; after: PlannedRoutePoint[] } => {
  if (points.length <= 2) {
    const middle = endpoint(at)
    return {
      before: [points[0], middle],
      after: [middle, points[points.length - 1]]
    }
  }
  let best = 1
  let bestDistance = Infinity
  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = haversineMeters(points[index], at)
    if (distance < bestDistance) {
      best = index
      bestDistance = distance
    }
  }
  return { before: points.slice(0, best + 1), after: points.slice(best) }
}
