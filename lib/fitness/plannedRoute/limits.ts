import { getPointsDistanceMeters } from '@/lib/fitness/plannedRoute/geometry'
import { PLANNED_ROUTE_LIMITS } from '@/lib/fitness/plannedRoute/types'

export type PlannedRouteLimit =
  'waypoints' | 'leg-points' | 'route-points' | 'distance'

/**
 * The first limit of `PLANNED_ROUTE_LIMITS` a route breaks, or null. Each leg
 * counts every one of its points, the boundary it shares with the next leg
 * too, as the API counts them (`PlannedRouteDocumentSchema`).
 */
export const getPlannedRouteLimit = ({
  waypoints,
  legs
}: {
  waypoints: readonly unknown[]
  legs: { lat: number; lng: number }[][]
}): PlannedRouteLimit | null => {
  if (waypoints.length > PLANNED_ROUTE_LIMITS.maxWaypoints) return 'waypoints'
  if (legs.some((leg) => leg.length > PLANNED_ROUTE_LIMITS.maxLegPoints)) {
    return 'leg-points'
  }
  const points = legs.reduce((sum, leg) => sum + leg.length, 0)
  if (points > PLANNED_ROUTE_LIMITS.maxRoutePoints) return 'route-points'
  const meters = legs.reduce(
    (sum, leg) => sum + getPointsDistanceMeters(leg),
    0
  )
  if (meters > PLANNED_ROUTE_LIMITS.maxDistanceMeters) return 'distance'
  return null
}

const count = (value: number) => value.toLocaleString('en-US')

export const getPlannedRouteLimitMessage = (
  limit: PlannedRouteLimit
): string => {
  switch (limit) {
    case 'waypoints':
      return `A route can have at most ${count(PLANNED_ROUTE_LIMITS.maxWaypoints)} points. Remove some to save it.`
    case 'leg-points':
      return `A stretch between two points can have at most ${count(PLANNED_ROUTE_LIMITS.maxLegPoints)} points along it. Add a point in between to save it.`
    case 'route-points':
      return `A route can have at most ${count(PLANNED_ROUTE_LIMITS.maxRoutePoints)} points along its line. Shorten it to save it.`
    case 'distance':
      return `A route can be at most ${count(PLANNED_ROUTE_LIMITS.maxDistanceMeters / 1000)} km long. Shorten it to save it.`
  }
}
