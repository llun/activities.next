import { formatFileSize } from '@/lib/utils/formatFileSize'

import { type BillingPlan, PLAN_LIMITS } from './plans'

interface Params {
  plan: BillingPlan
  /** What an account stores on it; null leaves the line out. */
  storageBytes: number | null
}

/**
 * What a plan gives, one line each: under the price on the front page and in
 * the sign-up form, and (after `describePlanProfiles`) on the pay page. All
 * three read it here, so they promise the same.
 */
export const getPlanIncluded = ({ plan, storageBytes }: Params): string[] => [
  ...(storageBytes
    ? [`Photos and videos up to ${formatFileSize(storageBytes)}`]
    : []),
  // Only posts on this plan are checked (lib/services/contentChecks).
  ...(plan === 'shared' ? ['Public posts are checked before they go out'] : []),
  'Cancel any time'
]

/** "1 profile", "3 profiles". */
export const describePlanProfiles = (plan: BillingPlan): string => {
  const { maxProfiles } = PLAN_LIMITS[plan]
  return `${maxProfiles} ${maxProfiles === 1 ? 'profile' : 'profiles'}`
}
