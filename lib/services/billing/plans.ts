// The plans paid hosting sells. Pure data: client components may import it.

/** `shared`: a profile on a shared domain. `domain`: the member's own domain. */
export const BILLING_PLANS = ['shared', 'domain'] as const
export type BillingPlan = (typeof BILLING_PLANS)[number]

export const BILLING_INTERVALS = ['month', 'year'] as const
export type BillingInterval = (typeof BILLING_INTERVALS)[number]

const MEGABYTE = 1024 * 1024
const GIGABYTE = 1024 * MEGABYTE

export type PlanLimits = {
  storageBytes: number
  maxImageBytes: number
  maxVideoBytes: number
  maxProfiles: number
}

export const PLAN_LIMITS: Record<BillingPlan, PlanLimits> = {
  shared: {
    storageBytes: GIGABYTE,
    maxImageBytes: 16 * MEGABYTE,
    maxVideoBytes: 40 * MEGABYTE,
    maxProfiles: 1
  },
  domain: {
    storageBytes: 10 * GIGABYTE,
    maxImageBytes: 16 * MEGABYTE,
    maxVideoBytes: 200 * MEGABYTE,
    maxProfiles: 3
  }
}
