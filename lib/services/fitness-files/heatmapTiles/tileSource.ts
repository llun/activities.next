import { FULL_MAP_PYRAMID_VARIANT } from '@/lib/types/database/fitnessRouteHeatmapTile'

import {
  TILE_EXTENT,
  TILE_LADDER_ZOOMS,
  TILE_MAX_ZOOM,
  TILE_MIN_ZOOM
} from './constants'
import { pyramidVariantKey } from './variant'

/**
 * What a client needs to fetch tiles for a heatmap: the version its URLs must
 * carry, the ladder it may ask for, and which pyramid (`variant`) the version
 * belongs to. Everything here is a build-time constant except `version` and
 * `variant`. The version is sent so the client can tell a rebuild apart from
 * a cache hit — it counts builds, not activities, so it says nothing about the
 * actor's data the way the generation counters do. It counts per pyramid row,
 * so it only orders builds of one `variant`: a client keys its cache on both.
 *
 * Null means "this heatmap has no tiles"; the client draws the untiled geometry
 * that ships with it, which is the only thing every surface has always had.
 */
export interface HeatmapTileSource {
  version: number
  minZoom: number
  maxZoom: number
  ladder: number[]
  extent: number
  /** The pyramid's `variantKey`: `''` for the full map. */
  variant: string
}

/**
 * Whether a heatmap row is the full map: every sport, all time.
 *
 * The full-map pyramid (`FULL_MAP_PYRAMID_VARIANT`) is the only pyramid anyone
 * but its owner may be served. Region is applied when tiles are served, not
 * when they are built, so every region of the full map reads that one pyramid;
 * a row filtered to one sport or one year has its own pyramid, owner-only.
 *
 * This is a SECURITY predicate, not only a presentation one: the public
 * surfaces read a pyramid only through `getSharedHeatmapPyramid`, which asks
 * it first, and the public tile route refuses a share it answers false for,
 * because serving the full map to a share scoped to one sport or one year
 * publishes every sport and every year. That is why it tests `activityType`
 * for null rather than for falsiness — the job keys only a null type as the
 * full map, and an empty string, which the API cannot currently store, would
 * otherwise be read here as "no filter" while the job read it as a filter that
 * matches nothing. Disagreeing in that direction would serve a whole history
 * behind a row showing none of it.
 */
export const isFullMapHeatmap = ({
  activityType,
  periodType
}: {
  activityType?: string | null
  periodType: string
}): boolean => activityType == null && periodType === 'all_time'

type TileSourceHeatmap = {
  activityType?: string | null
  periodType: string
  periodKey: string
}

type TileSourcePyramid = {
  status: string
  version: number
  variantKey: string
}

// The ladder for a completed build of exactly `variant`, else null.
const completedTileSource = (
  pyramid: TileSourcePyramid | null | undefined,
  variant: string
): HeatmapTileSource | null => {
  if (
    !pyramid ||
    pyramid.variantKey !== variant ||
    pyramid.status !== 'completed' ||
    pyramid.version < 1
  ) {
    return null
  }
  return {
    version: pyramid.version,
    minZoom: TILE_MIN_ZOOM,
    maxZoom: TILE_MAX_ZOOM,
    ladder: [...TILE_LADDER_ZOOMS],
    extent: TILE_EXTENT,
    variant
  }
}

const isPeriodType = (
  periodType: string
): periodType is 'all_time' | 'yearly' | 'monthly' =>
  periodType === 'all_time' ||
  periodType === 'yearly' ||
  periodType === 'monthly'

/**
 * The tile source for a heatmap row the OWNER is viewing: any scope that has a
 * pyramid of its own (the full map, a sport, a year), once that pyramid has
 * completed a build. The pyramid must be the row's own: one read for another
 * variant is answered null rather than served under this row.
 *
 * Never use this for a surface anyone else can see: use
 * `buildSharedHeatmapTileSource`.
 */
export const buildHeatmapTileSource = (
  heatmap: TileSourceHeatmap,
  pyramid: TileSourcePyramid | null | undefined
): HeatmapTileSource | null => {
  if (!isPeriodType(heatmap.periodType)) return null
  const variant = pyramidVariantKey({
    activityType: heatmap.activityType ?? null,
    periodType: heatmap.periodType,
    periodKey: heatmap.periodKey
  })
  if (variant === null) return null
  return completedTileSource(pyramid, variant)
}

/**
 * The tile source for a heatmap row on a PUBLIC surface (the share page, the
 * embed, the embed tiles route, the share image): the full map only, and only
 * from the full-map pyramid. A sport or year pyramid is never served to anyone
 * but its owner, whatever row asks.
 */
export const buildSharedHeatmapTileSource = (
  heatmap: { activityType?: string | null; periodType: string },
  pyramid: TileSourcePyramid | null | undefined
): HeatmapTileSource | null => {
  if (!isFullMapHeatmap(heatmap)) return null
  return completedTileSource(pyramid, FULL_MAP_PYRAMID_VARIANT)
}
