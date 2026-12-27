import type { PriceTerms } from './priceTerms'

// The plans paid hosting sells. Pure data: client components may import it.

/** `shared`: a profile on a shared domain. `domain`: the member's own domain. */
export const BILLING_PLANS = ['shared', 'domain'] as const
export type BillingPlan = (typeof BILLING_PLANS)[number]

export const BILLING_INTERVALS = ['month', 'year'] as const
export type BillingInterval = (typeof BILLING_INTERVALS)[number]

/** The Plan & payment page, which Stripe also sends people back to. */
export const BILLING_PATH = '/account/billing'

export type PlanPrice = {
  // In the smallest unit of the currency, as Stripe counts (300 is $3.00).
  amount: number
  // ISO 4217, in capitals.
  currency: string
  terms?: PriceTerms
}
export type PlanPrices = Record<BillingInterval, PlanPrice>

const MEGABYTE = 1024 * 1024
const GIGABYTE = 1024 * MEGABYTE

export type PlanLimits = {
  storageBytes: number
  maxImageBytes: number
  maxVideoBytes: number
  maxProfiles: number
}

/**
 * Extra storage is sold in steps on top of any plan, billed with it. Its price
 * in Stripe is for one step.
 */
export const EXTRA_STORAGE_STEP_BYTES = 5 * GIGABYTE
export const MAX_EXTRA_STORAGE_STEPS = 20

export const PLAN_LIMITS: Record<BillingPlan, PlanLimits> = {
  shared: {
    storageBytes: 5 * GIGABYTE,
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
