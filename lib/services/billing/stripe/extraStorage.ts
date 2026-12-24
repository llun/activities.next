import { z } from 'zod'

import { getBillingConfig } from '@/lib/config/billing'
import type { Database } from '@/lib/database/types'
import { canChangeExtraStorage } from '@/lib/services/billing/access'
import { withBillingLock } from '@/lib/services/billing/lock'
import {
  BILLING_INTERVALS,
  MAX_EXTRA_STORAGE_STEPS,
  type PlanPrice
} from '@/lib/services/billing/plans'
import { waitFor } from '@/lib/utils/waitFor'

import { StripeError, type StripeParams, requestStripe } from './request'
import {
  STORAGE_KEPT_KEY,
  STORAGE_PRICE_KEY,
  SubscriptionItem,
  readExtraStorage,
  splitSubscriptionItems
} from './subscriptionItems'
import { syncStripeSubscription } from './syncSubscription'

const SECOND_MS = 1000
/** How long a price that was shown can be bought at. */
const QUOTE_SECONDS = 15 * 60

const Subscription = z.object({
  id: z.string(),
  metadata: z.record(z.string(), z.string()).nullish(),
  pending_update: z.unknown().optional(),
  latest_invoice: z.object({ hosted_invoice_url: z.url().nullish() }).nullish(),
  items: z.object({ data: z.array(SubscriptionItem).min(1) })
})
type Subscription = z.infer<typeof Subscription>

const Preview = z.object({
  amount_due: z.number().int(),
  currency: z.string().length(3)
})

export type ExtraStorageRefusal =
  // Not on a plan that is paid right now, or it is about to end.
  | 'not-paid'
  // Nobody can buy it: its prices are not set up.
  | 'not-sold'
  // Changed or paid for somewhere else since the price was shown.
  | 'outdated'
  // More was chosen before, and its payment is still open.
  | 'waiting'

export type ExtraStorageQuote = {
  /** What to pay for the time until the period ends; null when nothing is due. */
  due: PlanPrice | null
  /** The moment the amount was worked out for, in seconds. */
  quotedAt: number
}

const EXPANDED = { expand: ['latest_invoice'] }

const read = (id: string) =>
  requestStripe(
    'GET',
    `subscriptions/${encodeURIComponent(id)}`,
    Subscription,
    EXPANDED
  )

const update = (id: string, params: StripeParams, idempotencyKey?: string) =>
  requestStripe(
    'POST',
    `subscriptions/${encodeURIComponent(id)}`,
    Subscription,
    { ...params, ...EXPANDED },
    idempotencyKey
  )

// The price the member already has for it stays theirs.
const getStorageItem = (
  { items, metadata }: Subscription,
  quantity: number
): StripeParams | null => {
  const { plan, storage } = splitSubscriptionItems(items.data, metadata)
  if (storage) {
    return quantity === 0
      ? { id: storage.id, deleted: true }
      : { id: storage.id, quantity }
  }
  const interval = BILLING_INTERVALS.find(
    (name) => name === plan.price.recurring?.interval
  )
  const price = interval && getBillingConfig().storagePrices[interval]
  return price ? { price, quantity } : null
}

const getPriceMark = ({ price }: StripeParams): StripeParams =>
  price ? { [STORAGE_PRICE_KEY]: price } : {}

// Why the member cannot have `steps` now, whatever it costs. Stripe takes one
// change with a payment at a time. More than was paid for is not sold while
// less is planned: that would start with taking the plan for less back, which
// stays that way when the payment then fails.
const getRefusal = (
  { items, metadata, pending_update: pending }: Subscription,
  steps: number
): ExtraStorageRefusal | null => {
  if (pending) return 'waiting'
  const { now, next } = readExtraStorage(items.data, metadata)
  if (steps <= now) return null
  const { month, year } = getBillingConfig().storagePrices
  if (!month || !year) return 'not-sold'
  return next < now || steps > MAX_EXTRA_STORAGE_STEPS ? 'outdated' : null
}

/** What it costs right now to have `steps` of extra storage instead. */
export const quoteExtraStorage = async (
  database: Database,
  accountId: string,
  steps: number
): Promise<ExtraStorageQuote | { refused: ExtraStorageRefusal }> => {
  const row = await database.getBillingSubscription({ accountId })
  if (!canChangeExtraStorage(row)) return { refused: 'not-paid' }
  const subscription = await read(row.providerSubscriptionId)
  const refused = getRefusal(subscription, steps)
  if (refused) return { refused }
  const { now } = readExtraStorage(
    subscription.items.data,
    subscription.metadata
  )
  const quotedAt = Math.floor(Date.now() / SECOND_MS)
  if (steps <= now) return { due: null, quotedAt }
  const item = getStorageItem(subscription, steps)
  if (!item) return { refused: 'not-sold' }
  const { amount_due: amount, currency } = await requestStripe(
    'POST',
    'invoices/create_preview',
    Preview,
    {
      subscription: subscription.id,
      subscription_details: {
        items: [item],
        proration_behavior: 'always_invoice',
        proration_date: quotedAt
      }
    }
  )
  return { due: { amount, currency: currency.toUpperCase() }, quotedAt }
}

type ExtraStorageChange =
  // `payUrl`: the bank or the card asks for something first, on Stripe's page.
  { payUrl: string | null } | { refused: ExtraStorageRefusal }

const applyChange = async (
  subscription: Subscription,
  steps: number,
  quotedAt: number | undefined
): Promise<ExtraStorageChange> => {
  const { id, items, metadata } = subscription
  const { now, next } = readExtraStorage(items.data, metadata)
  if (steps === next) return { payUrl: null }
  const refused = getRefusal(subscription, steps)
  if (refused) return { refused }
  const item = getStorageItem(subscription, steps)
  if (!item) return { refused: 'not-sold' }
  const { plan } = splitSubscriptionItems(items.data, metadata)

  if (steps <= now) {
    // Nothing to pay: from the next period on it is another number, and until
    // then the member keeps what was paid for.
    await update(id, {
      items: [item],
      proration_behavior: 'none',
      metadata: {
        ...getPriceMark(item),
        [STORAGE_KEPT_KEY]: `${now}:${plan.current_period_end}`
      }
    })
    return { payUrl: null }
  }

  // The price was shown a moment ago, and in this period: the one after it is
  // paid for in full.
  const age = quotedAt ? Date.now() / SECOND_MS - quotedAt : Infinity
  const isCurrent =
    age > -60 &&
    age < QUOTE_SECONDS &&
    quotedAt! >= (plan.current_period_start ?? 0)
  if (!isCurrent) return { refused: 'outdated' }
  const updated = await update(
    id,
    {
      items: [item],
      metadata: getPriceMark(item),
      proration_behavior: 'always_invoice',
      proration_date: quotedAt,
      // Stripe changes nothing until the invoice is paid, and forgets about it
      // after a day.
      payment_behavior: 'pending_if_incomplete'
    },
    `storage-${id}-${now}-${steps}-${quotedAt}`
  )
  if (!updated.pending_update) return { payUrl: null }
  const payUrl = updated.latest_invoice?.hosted_invoice_url
  if (!payUrl) {
    throw new StripeError('Stripe has no page to pay extra storage on', 200)
  }
  return { payUrl }
}

// Stripe may answer before the change it just took payment for is in place.
const waitUntilApplied = async (id: string, steps: number) => {
  for (const delay of [0, 500, 1500]) {
    if (delay) await waitFor(delay)
    const { items, metadata } = await read(id)
    if (readExtraStorage(items.data, metadata).next === steps) return
  }
}

/**
 * Gives the member `steps` of extra storage. More is charged at once for the
 * rest of the period and is there when that is paid; less costs nothing and
 * counts from the next period on. `from` and `quotedAt` say what the member
 * saw, so that nobody pays for something else than was shown.
 */
export const changeExtraStorage = async (
  database: Database,
  accountId: string,
  { steps, from, quotedAt }: { steps: number; from: number; quotedAt?: number }
): Promise<ExtraStorageChange> => {
  const row = await database.getBillingSubscription({ accountId })
  if (!canChangeExtraStorage(row)) return { refused: 'not-paid' }
  const id = row.providerSubscriptionId

  const change = await withBillingLock(database, accountId, async () => {
    const subscription = await read(id)
    const { now } = readExtraStorage(
      subscription.items.data,
      subscription.metadata
    )
    return now === from
      ? applyChange(subscription, steps, quotedAt)
      : { refused: 'outdated' as const }
  })
  if ('payUrl' in change && !change.payUrl) await waitUntilApplied(id, steps)
  await syncStripeSubscription(database, id)
  return change
}
