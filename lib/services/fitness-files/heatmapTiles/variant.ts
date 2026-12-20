import type { FitnessRouteHeatmapPeriodType } from '@/lib/types/database/fitnessRouteHeatmap'
import { FULL_MAP_PYRAMID_VARIANT } from '@/lib/types/database/fitnessRouteHeatmapTile'
import { isValidHeatmapPeriodKey } from '@/lib/utils/fitnessHeatmapPeriod'

export { FULL_MAP_PYRAMID_VARIANT }

// The stored column is varchar(255); a longer key cannot be a pyramid row.
const MAX_VARIANT_KEY_LENGTH = 255

/**
 * Which tile pyramid a heatmap scope maps to: `FULL_MAP_PYRAMID_VARIANT` for
 * every sport over all time, `${periodType}:${periodKey}:${activityType}` for a
 * sport, a year or both (`yearly:2024:` is every sport in 2024), and `null` for
 * a scope that never gets tiles: a month, an invalid period key, an empty
 * activity type, or a key too long for the column.
 *
 * The one producer of the key. It is never parsed back: callers always derive
 * it from a heatmap row or from validated request parameters. `periodType` and
 * `periodKey` have fixed grammars with no `:`, so the activity type, which may
 * hold anything, is the only free part and sits last.
 */
export const pyramidVariantKey = ({
  activityType,
  periodType,
  periodKey
}: {
  activityType: string | null | undefined
  periodType: FitnessRouteHeatmapPeriodType
  periodKey: string
}): string | null => {
  if (periodType === 'monthly') return null
  if (!isValidHeatmapPeriodKey(periodType, periodKey)) return null
  // An empty type is a filter that matches nothing to the job's file query,
  // not "every sport": keyed as the full map it would rebuild that over no
  // files and sweep it empty. The API cannot store one, so it gets no tiles.
  if (activityType === '') return null

  const activityTypeKey = activityType ?? ''
  if (periodType === 'all_time' && activityTypeKey === '') {
    return FULL_MAP_PYRAMID_VARIANT
  }

  const key = `${periodType}:${periodKey}:${activityTypeKey}`
  return key.length > MAX_VARIANT_KEY_LENGTH ? null : key
}
