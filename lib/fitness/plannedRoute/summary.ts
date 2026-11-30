import { formatDuration } from '@/lib/fitness/calendar/format'
import { estimateMovingSeconds } from '@/lib/fitness/plannedRoute/estimate'
import {
  PlannedRouteSport,
  isPlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'
import { getSportLabel } from '@/lib/services/fitness-files/sportTypes'
import {
  formatFitnessDistance,
  formatFitnessElevation
} from '@/lib/utils/fitness'

/**
 * The estimate for a stored route. A `sport` the planner does not offer (a row
 * written before the list changed) is timed at the default ride speed.
 */
export const estimatePlannedRouteSeconds = (
  distanceMeters: number,
  sport: string,
  speeds?: Partial<Record<PlannedRouteSport, number>>
): number | null =>
  isPlannedRouteSport(sport)
    ? estimateMovingSeconds(distanceMeters, sport, speeds)
    : estimateMovingSeconds(distanceMeters, 'ride')

/** "1h 38m", or null when there is nothing to time. */
export const formatPlannedRouteSeconds = (
  seconds: number | null
): string | null => (seconds === null ? null : formatDuration(seconds))

/** "Ride · 36.0 km · 40 m gain", then " · 1h 38m" when an estimate is given. */
export const formatPlannedRouteFacts = (
  route: {
    sport: string
    distanceMeters: number
    elevationGainMeters: number | null
  },
  movingSeconds: number | null = null
): string =>
  [
    getSportLabel(route.sport),
    formatFitnessDistance(route.distanceMeters),
    route.elevationGainMeters === null
      ? null
      : `${formatFitnessElevation(route.elevationGainMeters, { fallback: '0 m' })} gain`,
    formatPlannedRouteSeconds(movingSeconds)
  ]
    .filter(Boolean)
    .join(' · ')
