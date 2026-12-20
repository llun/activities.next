import { z } from 'zod'

import {
  NulFreeString,
  TrimmedOptionalActivityTypeParam
} from '@/lib/services/fitness-files/queryParams'
import { refineHeatmapPeriodKey } from '@/lib/utils/fitnessHeatmapPeriod'

import { FULL_MAP_PYRAMID_VARIANT, pyramidVariantKey } from './variant'

// A month never has a pyramid, so the owner tile route refuses one outright
// rather than answering "no tiles" for a scope that can never have any.
const HeatmapVariantQuery = z
  .object({
    activity_type: TrimmedOptionalActivityTypeParam,
    period_type: z.enum(['all_time', 'yearly']),
    period_key: NulFreeString
  })
  .superRefine(refineHeatmapPeriodKey)

const VARIANT_PARAMS = ['activity_type', 'period_type', 'period_key'] as const

/**
 * The pyramid variant an OWNER tile request names, read from its query string
 * with `searchParams.get` so a repeated parameter resolves the same way the
 * tile parser's do. No variant parameter at all means the full map, so a tab
 * opened before variants existed keeps working. Returns null for a request the
 * route must refuse: a month, a period key outside its grammar, or a scope too
 * long to be a pyramid.
 *
 * Only the owner route reads this. The public tile route takes its scope from
 * the shared row alone and never looks at these parameters.
 */
export const parseHeatmapVariantQuery = (
  searchParams: URLSearchParams
): { variantKey: string } | null => {
  if (VARIANT_PARAMS.every((name) => searchParams.get(name) === null)) {
    return { variantKey: FULL_MAP_PYRAMID_VARIANT }
  }
  const parsed = HeatmapVariantQuery.safeParse({
    activity_type: searchParams.get('activity_type') ?? undefined,
    period_type: searchParams.get('period_type') ?? undefined,
    period_key: searchParams.get('period_key') ?? undefined
  })
  if (!parsed.success) return null
  const variantKey = pyramidVariantKey({
    activityType: parsed.data.activity_type ?? null,
    periodType: parsed.data.period_type,
    periodKey: parsed.data.period_key
  })
  return variantKey === null ? null : { variantKey }
}
