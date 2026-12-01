import { PlannedRouteSport } from '@/lib/fitness/plannedRoute/types'
import { normalizeActivityTypeToSportKey } from '@/lib/services/fitness-files/sportTypes'

const kmh = (value: number) => value / 3.6

export const DEFAULT_PLANNED_ROUTE_SPEEDS_MPS: Record<
  PlannedRouteSport,
  number
> = {
  ride: kmh(22),
  gravel_ride: kmh(19),
  mountain_bike_ride: kmh(15),
  ebike_ride: kmh(24),
  run: kmh(10),
  trail_run: kmh(8),
  walk: kmh(5),
  hike: kmh(4)
}

const isPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

export const estimateMovingSeconds = (
  distanceMeters: number,
  sport: PlannedRouteSport,
  speeds?: Partial<Record<PlannedRouteSport, number>>
): number | null => {
  if (!isPositive(distanceMeters)) return null
  const custom = speeds?.[sport]
  const speed = isPositive(custom)
    ? custom
    : DEFAULT_PLANNED_ROUTE_SPEEDS_MPS[sport]
  return Math.round(distanceMeters / speed)
}

const MIN_DURATION_SECONDS = 600
const MIN_SPEED_MPS = 0.3
const MAX_SPEED_MPS = 20

export const getAverageSpeedsBySport = (
  summaries: {
    activityType: string | null
    totalDistanceMeters: number
    totalDurationSeconds: number
  }[]
): Partial<Record<PlannedRouteSport, number>> => {
  const sums = new Map<PlannedRouteSport, { meters: number; seconds: number }>()
  for (const row of summaries) {
    const sport = normalizeActivityTypeToSportKey(row.activityType)
    if (!sport || sport === 'virtual_ride') continue
    const sum = sums.get(sport) ?? { meters: 0, seconds: 0 }
    sum.meters += row.totalDistanceMeters
    sum.seconds += row.totalDurationSeconds
    sums.set(sport, sum)
  }
  const result: Partial<Record<PlannedRouteSport, number>> = {}
  for (const [sport, { meters, seconds }] of sums) {
    if (seconds < MIN_DURATION_SECONDS) continue
    const speed = meters / seconds
    if (speed >= MIN_SPEED_MPS && speed <= MAX_SPEED_MPS) result[sport] = speed
  }
  return result
}
