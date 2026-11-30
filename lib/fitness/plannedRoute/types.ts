import { SPORT_KEYS, SportKey } from '@/lib/services/fitness-files/sportTypes'

export type PlannedRouteSport = Exclude<SportKey, 'virtual_ride'>

export const PLANNED_ROUTE_SPORT_KEYS: readonly PlannedRouteSport[] =
  SPORT_KEYS.filter((key): key is PlannedRouteSport => key !== 'virtual_ride')

export const isPlannedRouteSport = (
  value: unknown
): value is PlannedRouteSport =>
  typeof value === 'string' &&
  (PLANNED_ROUTE_SPORT_KEYS as readonly string[]).includes(value)

export type PlannedRouteLegKind = 'snapped' | 'straight' | 'file'

/** One stretch between two consecutive waypoints, at least 2 points. */
export interface PlannedRouteLeg {
  kind: PlannedRouteLegKind
  /** Precision-6 polyline. */
  line: string
  /** Metres, exactly one per decoded point, or null. */
  elevation: number[] | null
}

export interface PlannedRouteDocument {
  version: 1
  waypoints: { lat: number; lng: number }[]
  legs: PlannedRouteLeg[]
}

export interface PlannedRoutePoint {
  lat: number
  lng: number
  elevation: number | null
}

export const PLANNED_ROUTE_POLYLINE_PRECISION = 6
export const PLANNED_ROUTE_PREVIEW_PRECISION = 5

export const PLANNED_ROUTE_LIMITS = {
  maxWaypoints: 200,
  maxLegPoints: 20_000,
  maxRoutePoints: 50_000,
  maxDistanceMeters: 2_000_000,
  maxRoutesPerActor: 500,
  minElevationMeters: -500,
  maxElevationMeters: 9_000,
  maxPreviewPoints: 120
} as const
