import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { getBillingConfig } from '@/lib/config/billing'
import type {
  BillingSubscription,
  BillingSubscriptionStatus
} from '@/lib/database/domains/billing/types'
import type { Database } from '@/lib/database/types'
import { withBillingLock } from '@/lib/services/billing/lock'
import {
  BILLING_INTERVALS,
  BILLING_PLANS,
  type BillingInterval,
  type BillingPlan
} from '@/lib/services/billing/plans'
import { logger } from '@/lib/utils/logger'

import { StripeError, requestStripe } from './request'

const SECOND_MS = 1000
/** Money back in full for this long after a payment. */
const REFUND_MS = 14 * 24 * 60 * 60 * SECOND_MS

const reference = z
  .union([z.string(), z.object({ id: z.string() }).transform(({ id }) => id)])
  .nullish()

const Subscription = z.object({
  id: z.string(),
  status: z.string(),
  customer: reference,
  cancel_at_period_end: z.boolean(),
  cancel_at: z.number().nullish(),
  ended_at: z.number().nullish(),
  latest_invoice: reference,
  metadata: z.record(z.string(), z.string()).nullish(),
  items: z.object({
    data: z
      .array(
        z.object({
          current_period_end: z.number().nullish(),
          price: z.object({
            id: z.string(),
            recurring: z.object({ interval: z.string() }).nullish()
          })
        })
      )
      .min(1)
  })
})
type Subscription = z.infer<typeof Subscription>

const Invoices = z.object({
  data: z.array(z.object({ amount_paid: z.number() }))
})
const Invoice = z.object({ created: z.number() })
const InvoicePayments = z.object({
  data: z.array(
    z.object({
      status: z.string(),
      payment: z.object({ payment_intent: reference })
    })
  )
})
const Anything = z.unknown()

const getSubscription = async (id: string): Promise<Subscription | null> => {
  try {
    return await requestStripe(
      'GET',
      `subscriptions/${encodeURIComponent(id)}`,
      Subscription
    )
  } catch (error) {
    if (error instanceof StripeError && error.status === 404) return null
    throw error
  }
}

/**
 * Whether what carries `metadata` was sold by another server that uses the same
 * Stripe account. Its accounts are unknown here, which must not read as gone.
 */
export const isOfAnotherServer = (
  metadata: Record<string, string> | null | undefined
): boolean =>
  Boolean(metadata?.server) && metadata?.server !== getConfig().host

const getStatus = ({ status }: Subscription): BillingSubscriptionStatus => {
  switch (status) {
    case 'active':
    case 'trialing':
      return 'active'
    case 'past_due':
      return 'past_due'
    case 'incomplete':
    case 'incomplete_expired':
      return 'pending'
    default:
      // canceled, unpaid (Stripe gave up on the renewal), paused.
      return 'canceled'
  }
}
const isLive = (subscription: Subscription) =>
  ['active', 'past_due'].includes(getStatus(subscription))

// The plan by its price. A price replaced since then is no longer in the
// configuration, so the plan written on the subscription at checkout counts.
const getPlan = ({
  items,
  metadata
}: Subscription): {
  plan: BillingPlan
  interval: BillingInterval | null
} | null => {
  const [{ price }] = items.data
  const { prices } = getBillingConfig()
  const plan =
    BILLING_PLANS.find((name) =>
      BILLING_INTERVALS.some((interval) => prices[name][interval] === price.id)
    ) ?? BILLING_PLANS.find((name) => name === metadata?.plan)
  if (!plan) return null
  return {
    plan,
    interval:
      BILLING_INTERVALS.find((name) => name === price.recurring?.interval) ??
      null
  }
}

// Counted anew each time, over every subscription the customer had, so an
// event that arrives twice counts once.
const countPaidPeriods = async (customer: string): Promise<number> => {
  const { data } = await requestStripe('GET', 'invoices', Invoices, {
    customer,
    status: 'paid',
    limit: 100
  })
  return data.filter((invoice) => invoice.amount_paid > 0).length
}

// Gives back a payment nobody can use, then ends the subscription. In that
// order, so a failure in between is tried again while it still reads as live.
const refundAndCancel = async (subscription: Subscription) => {
  if (subscription.latest_invoice) {
    const id = subscription.latest_invoice
    const invoice = await requestStripe(
      'GET',
      `invoices/${encodeURIComponent(id)}`,
      Invoice
    )
    if (Date.now() - invoice.created * SECOND_MS < REFUND_MS) {
      const { data } = await requestStripe(
        'GET',
        'invoice_payments',
        InvoicePayments,
        { invoice: id, status: 'paid' }
      )
      for (const { payment } of data) {
        if (!payment.payment_intent) continue
        try {
          await requestStripe(
            'POST',
            'refunds',
            Anything,
            { payment_intent: payment.payment_intent },
            `refund-${payment.payment_intent}`
          )
        } catch (error) {
          if (
            !(error instanceof StripeError) ||
            error.code !== 'charge_already_refunded'
          ) {
            throw error
          }
        }
      }
    }
  }
  await cancelStripeSubscription(subscription.id)
}

/** Ends a subscription now, without giving money back. */
export const cancelStripeSubscription = async (id: string): Promise<void> => {
  try {
    await requestStripe(
      'DELETE',
      `subscriptions/${encodeURIComponent(id)}`,
      Anything
    )
  } catch (error) {
    // Stripe does not know it any more, or it had ended.
    if (!(error instanceof StripeError) || error.status !== 404) throw error
  }
}

// Whether the account already has a plan that this subscription would double.
const hasOtherPlan = async (
  row: BillingSubscription | null,
  subscription: Subscription
): Promise<boolean> => {
  if (!row || row.providerSubscriptionId === subscription.id) return false
  if (row.status !== 'active' && row.status !== 'past_due') return false
  if (row.provider === 'manual' || !row.providerSubscriptionId) return true
  const other = await getSubscription(row.providerSubscriptionId)
  return Boolean(other && isLive(other))
}

const apply = async (
  database: Database,
  accountId: string,
  subscriptionId: string
): Promise<void> => {
  // Read again behind the lock: of two events at once, the one applied last
  // must not be the one that read first.
  const subscription = await getSubscription(subscriptionId)
  if (!subscription) return
  const live = isLive(subscription)
  const [account, row] = await Promise.all([
    database.getAccountFromId({ id: accountId }),
    database.getBillingSubscription({ accountId })
  ])
  if (!account || (live && (await hasOtherPlan(row, subscription)))) {
    if (!live) return
    logger.warn({
      message: account
        ? 'Refunding a second subscription of an account'
        : 'Refunding a subscription whose account is gone',
      accountId,
      subscriptionId
    })
    await refundAndCancel(subscription)
    return
  }

  const isCurrent = row?.providerSubscriptionId === subscription.id
  // An older subscription of the account ended: the newer one counts.
  if (!live && row?.providerSubscriptionId && !isCurrent) return
  const found = getPlan(subscription)
  if (!found && !row) return

  const paidPeriods = subscription.customer
    ? await countPaidPeriods(subscription.customer)
    : (row?.paidPeriods ?? 0)
  const status = getStatus(subscription)
  // A first payment that never came is still a sign-up waiting for one, not a
  // plan that lapsed.
  const neverPaid =
    status === 'canceled' &&
    paidPeriods === 0 &&
    (!row || row.status === 'pending')
  const [item] = subscription.items.data

  if (live) await database.approveAccount({ accountId })
  await database.saveBillingSubscription({
    accountId,
    plan: found?.plan ?? row!.plan,
    billingInterval: found?.interval,
    status: neverPaid ? 'pending' : status,
    provider: 'stripe',
    providerCustomerId: subscription.customer,
    providerSubscriptionId: subscription.id,
    currentPeriodEnd: item.current_period_end
      ? item.current_period_end * SECOND_MS
      : null,
    cancelAtPeriodEnd:
      subscription.cancel_at_period_end || Boolean(subscription.cancel_at),
    paidPeriods,
    // A lapse that already runs keeps its start.
    ...(row?.status !== 'canceled' && subscription.ended_at
      ? { lapsedAt: subscription.ended_at * SECOND_MS }
      : {})
  })

  if (live && row?.lapseNotice === 'delete_final') {
    // Paid at the last moment: call off what the sweep scheduled.
    for (const profile of await database.getActorsForAccount({ accountId })) {
      if (profile.deletionStatus === 'scheduled') {
        await database.cancelActorDeletion({ actorId: profile.id })
      }
    }
  }
}

/**
 * Makes the account's plan what its Stripe subscription is right now.
 * Everything is read from Stripe, never from an event, so events may arrive
 * late, twice or in any order. Answers with the account it is for, or null
 * when the subscription is not one this server sold.
 */
export const syncStripeSubscription = async (
  database: Database,
  subscriptionId: string,
  // Whose checkout it came from, when the caller knows.
  buyerAccountId?: string | null
): Promise<string | null> => {
  const subscription = await getSubscription(subscriptionId)
  if (!subscription) return null
  if (isOfAnotherServer(subscription.metadata)) return null
  const accountId =
    subscription.metadata?.accountId ??
    (await database.getAccountIdOfProviderSubscription({
      provider: 'stripe',
      providerSubscriptionId: subscription.id
    })) ??
    buyerAccountId
  if (!accountId) return null
  await withBillingLock(database, accountId, () =>
    apply(database, accountId, subscription.id)
  )
  return accountId
}

const Found = z.object({ data: z.array(Subscription) })

/**
 * Looks at Stripe for a payment of an account this server was never told
 * about. True when there is one, and the account now has its plan. Must not be
 * called behind the billing lock.
 */
export const recoverStripeSubscription = async (
  database: Database,
  accountId: string
): Promise<boolean> => {
  if (!getBillingConfig().secretKey) return false
  const { data } = await requestStripe('GET', 'subscriptions/search', Found, {
    // Account ids are UUIDs; anything else must not reach the query.
    query: `metadata['accountId']:'${accountId.replace(/[^\w-]/g, '')}'`
  })
  const paid = data.find(isLive)
  return Boolean(paid && (await syncStripeSubscription(database, paid.id)))
}

const CheckoutSession = z.object({
  client_reference_id: z.string().nullish(),
  subscription: reference
})

/**
 * Brings the account's plan up to date when its owner asks, for the page they
 * come back to before the webhook arrived. `checkoutId` comes from the address
 * of that page, so it counts only when the checkout was this account's.
 */
export const refreshStripeSubscription = async (
  database: Database,
  accountId: string,
  checkoutId?: string
): Promise<void> => {
  if (checkoutId) {
    const session = await requestStripe(
      'GET',
      `checkout/sessions/${encodeURIComponent(checkoutId)}`,
      CheckoutSession
    )
    if (session.client_reference_id === accountId && session.subscription) {
      await syncStripeSubscription(database, session.subscription, accountId)
      return
    }
  }
  const row = await database.getBillingSubscription({ accountId })
  if (row?.providerSubscriptionId) {
    await syncStripeSubscription(database, row.providerSubscriptionId)
  }
}
