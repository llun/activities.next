import { z } from 'zod'

import { getBillingConfig, isExtraStorageSold } from '@/lib/config/billing'
import {
  BILLING_INTERVALS,
  type BillingInterval,
  type BillingPlan,
  type PlanPrice,
  type PlanPrices
} from '@/lib/services/billing/plans'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  PRICE_EXPAND,
  SUBSCRIPTION_EXPAND,
  getPaidPrice,
  withPriceTerms
} from './priceTerms'
import { requestStripe } from './request'
import {
  SubscriptionItem,
  readExtraStorage,
  splitSubscriptionItems
} from './subscriptionItems'

// Loose, so that the server's own price terms can read more of the answer.
const PriceAnswer = z.looseObject({
  active: z.boolean(),
  unit_amount: z.number().int().nonnegative(),
  currency: z.string().length(3),
  recurring: z.object({
    interval: z.enum(BILLING_INTERVALS),
    interval_count: z.literal(1)
  })
})

const toPlanPrice = ({
  unit_amount: amount,
  currency
}: {
  unit_amount: number
  currency: string
}): PlanPrice => ({ amount, currency: currency.toUpperCase() })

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
    PriceAnswer,
    { expand: PRICE_EXPAND }
  )
  // What the page says a member pays has to be what Stripe then charges.
  if (!price.active || price.recurring.interval !== interval) {
    throw new Error(
      `The Stripe price set for a ${interval} is not an active price per ${interval}`
    )
  }
  return withPriceTerms(toPlanPrice(price), price)
}

const getPrices = (
  what: BillingPlan | 'storage',
  { month, year }: Record<BillingInterval, string | null>
): Promise<PlanPrices | null> => {
  if (!getBillingConfig().secretKey || !month || !year) {
    return Promise.resolve(null)
  }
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
          plan: what,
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

/**
 * What the plan costs, as Stripe has it: the amounts are set there only. Null
 * when the prices are not set up or cannot be read right now. Kept for ten
 * minutes, so a changed amount shows within that time.
 */
export const getPlanPrices = (plan: BillingPlan): Promise<PlanPrices | null> =>
  getPrices(plan, getBillingConfig().prices[plan])

/** The same for one step of extra storage; null while its size is not set. */
export const getStoragePrices = async (): Promise<PlanPrices | null> =>
  isExtraStorageSold()
    ? getPrices('storage', getBillingConfig().storagePrices)
    : null

const MemberPrice = z.looseObject({
  id: z.string(),
  unit_amount: z.number().int().nonnegative(),
  currency: z.string().length(3)
})

const SubscriptionAnswer = z.looseObject({
  metadata: z.record(z.string(), z.string()).nullish(),
  pending_update: z
    .object({
      subscription_items: z.array(SubscriptionItem.omit({ id: true })).nullish()
    })
    .nullish(),
  latest_invoice: z
    .looseObject({ hosted_invoice_url: z.url().nullish() })
    .nullish(),
  items: z.object({
    data: z
      .array(SubscriptionItem.extend({ price: MemberPrice }).loose())
      .min(1)
  })
})

export type MemberCharges = {
  plan: PlanPrice
  /** One step of extra storage; null for a member who has none. */
  storageStep: PlanPrice | null
  /** More storage that waits for a payment, on Stripe's page if it has one. */
  pendingStorage: { steps: number; url: string | null } | null
}

/**
 * What a member pays, which stays the price of the day they bought it when it
 * costs something else now. Null when Stripe does not say.
 */
export const getMemberCharges = async (
  subscriptionId: string
): Promise<MemberCharges | null> => {
  try {
    const answer = await requestStripe(
      'GET',
      `subscriptions/${encodeURIComponent(subscriptionId)}`,
      SubscriptionAnswer,
      { expand: ['latest_invoice', ...SUBSCRIPTION_EXPAND] }
    )
    const { items, metadata, pending_update: pending } = answer
    const { plan, storage } = splitSubscriptionItems(items.data, metadata)
    const url = answer.latest_invoice?.hosted_invoice_url ?? null
    const { now } = readExtraStorage(items.data, metadata)
    // Stripe does not say whether these are all items or only the changed ones.
    const waiting = pending?.subscription_items ?? []
    const steps = readExtraStorage([...waiting, ...items.data], metadata).next
    const getPaid = (price: z.infer<typeof MemberPrice>) =>
      getPaidPrice(toPlanPrice(price), { price, subscription: answer })
    return {
      plan: getPaid(plan.price),
      storageStep: storage && getPaid(storage.price),
      pendingStorage: steps > now ? { steps, url } : null
    }
  } catch (error) {
    logger.error({
      message: 'What a member pays could not be read from Stripe',
      subscriptionId,
      err: toLoggableError(error)
    })
    return null
  }
}

/** For tests. */
export const clearPlanPrices = () => cache.clear()
