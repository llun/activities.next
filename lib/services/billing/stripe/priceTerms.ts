import { z } from 'zod'

import type { PlanPrice } from '@/lib/services/billing/plans'
import type { CheckoutChoice } from '@/lib/services/billing/priceTerms'

import type { StripeParams } from './request'

// The server's half of `lib/services/billing/priceTerms.ts`, which says what
// this is for. Nothing here changes a price or a payment.

/** What to have Stripe include when it is asked for a price. */
export const PRICE_EXPAND: string[] = []

/** The same for the subscription of a member. */
export const SUBSCRIPTION_EXPAND: string[] = []

/**
 * Adds the terms to a price that is sold, from Stripe's whole answer. Throws
 * for a price that must not be sold as it is set up, which keeps sign-ups
 * closed.
 */
export const withPriceTerms = (price: PlanPrice, _answer: unknown): PlanPrice =>
  price

/** What a member really pays for one of the prices of a subscription. */
export const getPaidPrice = (
  price: PlanPrice,
  _answer: { price: unknown; subscription: unknown }
): PlanPrice => price

/** What `getCheckoutChoice` sends. */
export const CheckoutChoiceRequest: z.ZodType<CheckoutChoice> = z
  .object({})
  .transform(() => ({}))

/** What the choice adds to the checkout at Stripe. */
export const getCheckoutParams = (
  _choice?: CheckoutChoice
): StripeParams => ({})
