import type { Database } from '@/lib/database/types'
import type { FitnessRouteHeatmapPyramid } from '@/lib/types/database/fitnessRouteHeatmapTile'
import { FULL_MAP_PYRAMID_VARIANT } from '@/lib/types/database/fitnessRouteHeatmapTile'

import { isFullMapHeatmap } from './tileSource'

/**
 * The pyramid a PUBLIC surface may read for a shared heatmap row: the actor's
 * full map when the row is the full map, and nothing otherwise. Every public
 * reader goes through this, so none of them can name a sport or year pyramid
 * — those are the owner's alone — and the variant is always taken from the
 * row, never from anything the caller sent.
 */
export const getSharedHeatmapPyramid = async (
  database: Pick<Database, 'getFitnessRouteHeatmapPyramid'>,
  heatmap: {
    actorId: string
    activityType?: string | null
    periodType: string
  }
): Promise<FitnessRouteHeatmapPyramid | null> => {
  if (!isFullMapHeatmap(heatmap)) return null
  return database.getFitnessRouteHeatmapPyramid({
    actorId: heatmap.actorId,
    variantKey: FULL_MAP_PYRAMID_VARIANT
  })
}
