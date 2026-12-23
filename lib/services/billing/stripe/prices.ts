import { z } from 'zod'

import { getBillingConfig } from '@/lib/config/billing'
import {
  BILLING_INTERVALS,
  type BillingInterval,
  type BillingPlan,
  type PlanPrice,
  type PlanPrices
} from '@/lib/services/billing/plans'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { requestStripe } from './request'

const PriceAnswer = z.object({
  active: z.boolean(),
  unit_amount: z.number().int().nonnegative(),
  currency: z.string().length(3),
  recurring: z.object({
    interval: z.enum(BILLING_INTERVALS),
    interval_count: z.literal(1)
  })
})

const CACHE_MS = 10 * 60 * 1000
// So that a page does not wait for Stripe on every view while it is down.
const FAILURE_CACHE_MS = 60 * 1000

const cache = new Map<
  string,
  { expiresAt: number; prices: Promise<PlanPrices | null> }
>()

const readPrice = async (
  id: string,
  interval: BillingInterval
): Promise<PlanPrice> => {
  const price = await requestStripe(
    'GET',
    `prices/${encodeURIComponent(id)}`,
    PriceAnswer
  )
  // What the page says a member pays has to be what Stripe then charges.
  if (!price.active || price.recurring.interval !== interval) {
    throw new Error(
      `The Stripe price set for a ${interval} is not an active price per ${interval}`
    )
  }
  return {
    amount: price.unit_amount,
    currency: price.currency.toUpperCase()
  }
}

/**
 * What the plan costs, as Stripe has it: the amounts are set there only. Null
 * when the prices are not set up or cannot be read right now. Kept for ten
 * minutes, so a changed amount shows within that time.
 */
export const getPlanPrices = (
  plan: BillingPlan
): Promise<PlanPrices | null> => {
  const { secretKey, prices } = getBillingConfig()
  const { month, year } = prices[plan]
  if (!secretKey || !month || !year) return Promise.resolve(null)

  const key = `${month} ${year}`
  const cached = cache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.prices

  const entry = {
    expiresAt: Date.now() + CACHE_MS,
    prices: Promise.all([
      readPrice(month, 'month'),
      readPrice(year, 'year')
    ]).then(
      ([perMonth, perYear]) => ({ month: perMonth, year: perYear }),
      (error: unknown) => {
        logger.error({
          message: 'The prices of a plan could not be read from Stripe',
          plan,
          err: toLoggableError(error)
        })
        entry.expiresAt = Date.now() + FAILURE_CACHE_MS
        return null
      }
    )
  }
  cache.set(key, entry)
  return entry.prices
}

const SubscriptionAnswer = z.object({
  items: z.object({
    data: z
      .array(
        z.object({
          price: PriceAnswer.pick({ unit_amount: true, currency: true })
        })
      )
      .min(1)
  })
})

/**
 * What a member pays, which stays the price of the day they signed up when the
 * plan costs something else now. Null when Stripe does not say.
 */
export const getMemberPrice = async (
  subscriptionId: string
): Promise<PlanPrice | null> => {
  try {
    const { items } = await requestStripe(
      'GET',
      `subscriptions/${encodeURIComponent(subscriptionId)}`,
      SubscriptionAnswer
    )
    const [{ price }] = items.data
    return {
      amount: price.unit_amount,
      currency: price.currency.toUpperCase()
    }
  } catch (error) {
    logger.error({
      message: 'The price a member pays could not be read from Stripe',
      subscriptionId,
      err: toLoggableError(error)
    })
    return null
  }
}

/** For tests. */
export const clearPlanPrices = () => cache.clear()
