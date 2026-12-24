import { z } from 'zod'

import { getBillingConfig } from '@/lib/config/billing'
import { BILLING_INTERVALS } from '@/lib/services/billing/plans'

export const SubscriptionItem = z.object({
  id: z.string(),
  quantity: z.number().int().nonnegative().nullish(),
  // Seconds, as everywhere in Stripe.
  current_period_start: z.number().nullish(),
  current_period_end: z.number().nullish(),
  price: z.object({
    id: z.string(),
    recurring: z.object({ interval: z.string() }).nullish()
  })
})
export type SubscriptionItem = z.infer<typeof SubscriptionItem>

type Metadata = Record<string, string> | null | undefined

/**
 * What the subscription's metadata says about extra storage: the price it is
 * bought at, which tells its item from the plan's after both prices were
 * replaced in the configuration, and what was paid for until a period ends,
 * as `<steps>:<end>`.
 */
export const STORAGE_PRICE_KEY = 'storage_price'
export const STORAGE_KEPT_KEY = 'storage_kept'

/** A subscription holds the plan and, once bought, extra storage. */
export const splitSubscriptionItems = <Item extends { price: { id: string } }>(
  items: Item[],
  metadata: Metadata
): { plan: Item; storage: Item | null } => {
  const { storagePrices } = getBillingConfig()
  const known = [
    ...BILLING_INTERVALS.map((interval) => storagePrices[interval]),
    metadata?.[STORAGE_PRICE_KEY]
  ]
  const isStorage = (item: Item) => known.includes(item.price.id)
  return {
    plan: items.find((item) => !isStorage(item)) ?? items[0],
    storage: items.length > 1 ? (items.find(isStorage) ?? null) : null
  }
}

/**
 * The steps of extra storage the member has now, and those the next period is
 * paid for. Less only counts from the next period on: what was paid for stays
 * until then.
 */
export const readExtraStorage = (
  items: Omit<SubscriptionItem, 'id'>[],
  metadata: Metadata
): { now: number; next: number } => {
  const { plan, storage } = splitSubscriptionItems(items, metadata)
  const next = storage ? (storage.quantity ?? 1) : 0
  const [steps, end] = (metadata?.[STORAGE_KEPT_KEY] ?? '').split(':')
  const isThisPeriod = Boolean(end) && Number(end) === plan.current_period_end
  const kept = isThisPeriod ? Number(steps) || 0 : 0
  return { now: Math.max(next, kept), next }
}
