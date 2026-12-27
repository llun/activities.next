import type { ReactNode } from 'react'

import type { BillingInterval, PlanPrices } from '@/lib/services/billing/plans'

// The part of `lib/services/billing/priceTerms.ts` that people see, which says
// what this is for. A hook, because terms can depend on who looks at the page.

export type PriceTermsView = {
  /** What to show; null while Stripe does not say. */
  prices: PlanPrices | null
  /** Follows a single price, such as " plus tax". */
  suffix: string
  /** Ends a sentence that names the prices, such as ", tax included". */
  note: string
  /** Explains a price in the line under it, in place of the usual one. */
  hints: Partial<Record<BillingInterval, string>>
  /** A form field the prices depend on. */
  field: ReactNode
}

export const usePriceTerms = (prices: PlanPrices | null): PriceTermsView => ({
  prices,
  suffix: '',
  note: '',
  hints: {},
  field: null
})
