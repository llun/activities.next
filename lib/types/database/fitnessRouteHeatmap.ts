export type FitnessRouteHeatmapPeriodType = 'all_time' | 'yearly' | 'monthly'
export type FitnessRouteHeatmapStatus =
  'pending' | 'generating' | 'completed' | 'failed' | 'cancelled'

export interface FitnessRouteHeatmapPoint {
  lat: number
  lng: number
}

export interface FitnessRouteHeatmapSegment {
  isHiddenByPrivacy?: boolean
  points: FitnessRouteHeatmapPoint[]
}

export interface FitnessRouteHeatmapBounds {
  minLat: number
  maxLat: number
  minLng: number
  maxLng: number
}

export interface FitnessRouteHeatmap {
  id: string
  actorId: string
  activityType?: string
  periodType: FitnessRouteHeatmapPeriodType
  periodKey: string
  /**
   * Serialized region scope: a sorted, semicolon-joined list of `rect:` tokens
   * (e.g. "rect:52.60,5.60,52.00,6.20"). Empty string '' means world-wide (no
   * region filter). See `serializeRegions` in `lib/fitness/regions`.
   */
  region: string
  periodStart?: number
  periodEnd?: number
  bounds?: FitnessRouteHeatmapBounds
  segments: FitnessRouteHeatmapSegment[]
  status: FitnessRouteHeatmapStatus
  error?: string
  activityCount: number
  pointCount: number
  /**
   * Total number of fitness files the generation run needs to scan, used as the
   * progress denominator. 0 means "not yet computed".
   */
  totalCount: number
  cursorOffset: number
  isPartial: boolean
  /**
   * Opt-in public share token. When set, the heatmap is reachable through the
   * unauthenticated `/embed/heatmap/<token>` surface; null/undefined = private.
   */
  shareToken?: string | null
  createdAt: number
  updatedAt: number
  deletedAt?: number
}

export type FitnessRouteHeatmapSummary = Omit<
  FitnessRouteHeatmap,
  'bounds' | 'segments'
>

/**
 * A user-facing label for a route-heatmap region, scoped to one `(actorId,
 * region)` pair. The region label is deliberately NOT part of the serialized
 * region cache key (see `lib/fitness/regions`), so it is persisted to survive
 * reloads instead of reverting to the generic "Map area".
 */
export interface FitnessRouteHeatmapRegionName {
  region: string
  name: string
}

/**
 * What the route heatmap's Sport and Year menus can offer: the sports and the
 * UTC years with at least one route. Each sport carries its own years, so a
 * picked sport narrows the Year menu and a picked year narrows the Sport menu.
 */
export interface RouteHeatmapFilterOptions {
  sports: Array<{ activityType: string; years: number[] }>
  years: number[]
}
