import { describePlanPrice } from './planPrice'
import type { PlanPrice, PlanPrices } from './plans'

// The place for a server with more to say about its prices than the amount set
// in Stripe, such as the tax that comes on top. Here none of it does anything:
// pages show Stripe's amount and the checkout asks for it. A server with its own
// terms replaces the three files that hold them, this one,
// `stripe/priceTerms.ts` and `lib/components/billing/usePriceTerms.tsx`, and
// nothing else. Client components import this one.

/** What the server's own terms keep with a price; empty here. */
export type PriceTerms = Record<string, never>

/** What the checkout is told about the person who pays; empty here. */
export type CheckoutChoice = Record<string, never>

/** Sent along when somebody goes to pay. */
export const getCheckoutChoice = (): CheckoutChoice => ({})

/**
 * What several things cost together. Null when they are in different
 * currencies.
 */
export const addPrices = (
  first: PlanPrice,
  times: number,
  second: PlanPrice | null = null,
  secondTimes = 0
): PlanPrice | null => {
  const amount = first.amount * times
  if (!second || secondTimes === 0) return { ...first, amount }
  if (second.currency !== first.currency) return null
  return { ...first, amount: amount + second.amount * secondTimes }
}

/**
 * What something sold today costs a member, given what they pay for the plan.
 * Null when that cannot be told.
 */
export const getPriceForMember = (
  price: PlanPrice,
  _paid: PlanPrice | null
): PlanPrice | null => price

/** The prices of a plan for an admin: "$3 a month, $36 a year". */
export const describePriceList = ({ month, year }: PlanPrices): string =>
  `${describePlanPrice(month, 'month')}, ${describePlanPrice(year, 'year')}`

/** What else the prices in Stripe need, for Admin. */
export const PRICES_NEED = ''
