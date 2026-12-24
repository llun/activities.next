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
import {
  SubscriptionItem,
  readExtraStorage,
  splitSubscriptionItems
} from './subscriptionItems'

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
  metadata: z.record(z.string(), z.string()).nullish(),
  items: z.object({ data: z.array(SubscriptionItem).min(1) })
})
type Subscription = z.infer<typeof Subscription>

const Invoices = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      amount_paid: z.number(),
      billing_reason: z.string().nullish()
    })
  )
})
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
 * Whose subscription it is, or null when this server did not sell it. The
 * Stripe account may sell other things, also to people who type an account id
 * of this server somewhere, so only two things count: the mark that checkout
 * writes on every subscription, and a plan that was saved with it before (the
 * server may have changed its host since).
 */
const getBuyer = async (
  database: Database,
  { id, metadata }: Subscription
): Promise<string | null> =>
  (await database.getAccountIdOfProviderSubscription({
    provider: 'stripe',
    providerSubscriptionId: id
  })) ??
  (metadata?.server === getConfig().host ? (metadata.accountId ?? null) : null)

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
  const { price } = splitSubscriptionItems(items.data, metadata).plan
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
// event that arrives twice counts once. A change in between (extra storage) is
// not a period.
const countPaidPeriods = async (customer: string): Promise<number> => {
  const { data } = await requestStripe('GET', 'invoices', Invoices, {
    customer,
    status: 'paid',
    limit: 100
  })
  return data.filter(
    ({ amount_paid: amount, billing_reason: reason }) =>
      amount > 0 && reason !== 'subscription_update'
  ).length
}

// A payment method that takes days (a bank debit) makes the subscription
// active before any money came. Stripe calls the first invoice paid only then.
const wasEverPaid = async (subscription: string): Promise<boolean> => {
  const { data } = await requestStripe('GET', 'invoices', Invoices, {
    subscription,
    status: 'paid',
    limit: 1
  })
  return data.length > 0
}

const refund = async (
  database: Database,
  accountId: string,
  paymentIntent: string
): Promise<boolean> => {
  try {
    await requestStripe(
      'POST',
      'refunds',
      Anything,
      { payment_intent: paymentIntent },
      `refund-${paymentIntent}`
    )
    return true
  } catch (error) {
    if (!(error instanceof StripeError)) throw error
    if (error.code === 'charge_already_refunded') return true
    // Worth another try: Stripe could not be reached, was busy or broken, or
    // is working on this very refund (409).
    const { status } = error
    const isRefusal =
      status !== null &&
      status >= 400 &&
      status < 500 &&
      ![409, 429].includes(status)
    if (!isRefusal) throw error
    // Never possible (disputed, or a method without refunds). The
    // subscription must still end, so it is written down for a person.
    logger.error({
      message: 'A payment has to be paid back by hand in Stripe',
      accountId,
      paymentIntent,
      err: error
    })
    await database.saveBillingEvent({
      provider: 'stripe',
      eventId: `refund-${paymentIntent}`,
      type: 'refund',
      status: 'failed',
      accountId,
      error: error.message
    })
    return false
  }
}

// Pays back what was paid in the last 14 days, then ends the subscription. In that
// order, so a failure in between is tried again while it still reads as live.
const refundAndCancel = async (
  database: Database,
  accountId: string,
  subscription: Subscription,
  reason: string
) => {
  let refunded = 0
  const { data: invoices } = await requestStripe('GET', 'invoices', Invoices, {
    subscription: subscription.id,
    status: 'paid',
    created: { gte: Math.floor((Date.now() - REFUND_MS) / SECOND_MS) },
    limit: 100
  })
  for (const { id } of invoices) {
    const { data } = await requestStripe(
      'GET',
      'invoice_payments',
      InvoicePayments,
      { invoice: id, status: 'paid' }
    )
    for (const { payment } of data) {
      if (!payment.payment_intent) continue
      if (await refund(database, accountId, payment.payment_intent)) {
        refunded += 1
      }
    }
  }
  await cancelSubscription(subscription.id)
  logger.warn({
    message: 'Ended a subscription nobody can use',
    reason,
    accountId,
    subscriptionId: subscription.id,
    refunded
  })
}

const cancelSubscription = async (id: string): Promise<void> => {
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

const holdsPlan = (row: BillingSubscription | null) =>
  row?.status === 'active' || row?.status === 'past_due'

// Whether the account already has a plan that this subscription would double.
// A plan an admin granted is one, also when the row still names the
// subscription the account paid for before.
const hasOtherPlan = async (
  row: BillingSubscription | null,
  subscription: Subscription
): Promise<boolean> => {
  if (!row || !holdsPlan(row)) return false
  if (row.provider === 'manual') return true
  if (row.providerSubscriptionId === subscription.id) return false
  if (!row.providerSubscriptionId) return true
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
  // Its money is still on the way; the event that it came follows.
  if (live && !(await wasEverPaid(subscription.id))) return
  const [account, row] = await Promise.all([
    database.getAccountFromId({ id: accountId }),
    database.getBillingSubscription({ accountId })
  ])
  if (!account) {
    if (live) {
      await refundAndCancel(database, accountId, subscription, 'no account')
    }
    return
  }
  if (live && (await hasOtherPlan(row, subscription))) {
    await refundAndCancel(database, accountId, subscription, 'second plan')
    return
  }
  const profiles = live ? await database.getActorsForAccount({ accountId }) : []
  if (
    live &&
    !holdsPlan(row) &&
    profiles.every(({ deletionStatus }) => deletionStatus === 'deleting')
  ) {
    // Paid on a page opened before the sweep began to delete the account.
    await refundAndCancel(database, accountId, subscription, 'being deleted')
    return
  }

  if (!live) {
    // An end, or a start that failed, counts for the plan it was the payment
    // of, and once: saving a lapse again would put off what is due next.
    // Whatever else the account has (a newer subscription, a plan an admin
    // granted, nothing) stays.
    if (!row || row.provider === 'manual' || row.status === 'canceled') return
    const isItsPayment = row.providerSubscriptionId
      ? row.providerSubscriptionId === subscription.id
      : row.status === 'pending'
    if (!isItsPayment) return
  }
  const found = getPlan(subscription)
  if (!found && !row) return

  const paidPeriods = subscription.customer
    ? await countPaidPeriods(subscription.customer)
    : (row?.paidPeriods ?? 0)
  const status = getStatus(subscription)
  // A first payment that never came is still a sign-up waiting for one, not a
  // plan that lapsed.
  const neverPaid =
    status === 'canceled' && paidPeriods === 0 && row?.status === 'pending'
  const { items, metadata } = subscription
  const { plan: item } = splitSubscriptionItems(items.data, metadata)
  const extraStorage = readExtraStorage(items.data, metadata)

  if (live && row?.lapseNotice === 'delete_final') {
    // Paid at the last moment: call off what the sweep scheduled. Before the
    // plan is saved, which forgets that there was a warning.
    for (const profile of profiles) {
      if (profile.deletionStatus === 'scheduled') {
        await database.cancelActorDeletion({ actorId: profile.id })
      }
    }
  }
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
    extraStorage: extraStorage.now,
    nextExtraStorage: extraStorage.next,
    ...(subscription.ended_at
      ? { lapsedAt: subscription.ended_at * SECOND_MS }
      : {})
  })
}

/**
 * Makes the account's plan what its Stripe subscription is right now.
 * Everything is read from Stripe, never from an event, so events may arrive
 * late, twice or in any order. Answers with the account it is for, or null
 * when the subscription is not one this server sold.
 */
export const syncStripeSubscription = async (
  database: Database,
  subscriptionId: string
): Promise<string | null> => {
  const subscription = await getSubscription(subscriptionId)
  if (!subscription) return null
  const accountId = await getBuyer(database, subscription)
  if (!accountId) return null
  await withBillingLock(database, accountId, () =>
    apply(database, accountId, subscription.id)
  )
  return accountId
}

/**
 * Stops charging an account nobody can use any more, paying back what it paid
 * in the last 14 days. Null when Stripe does not know the subscription.
 */
export const endStripeSubscription = async (
  database: Database,
  accountId: string,
  subscriptionId: string
): Promise<string | null> => {
  const subscription = await getSubscription(subscriptionId)
  if (subscription && isLive(subscription)) {
    await refundAndCancel(database, accountId, subscription, 'no profiles')
  }
  return syncStripeSubscription(database, subscriptionId)
}

const Found = z.object({ data: z.array(Subscription) })

/**
 * Looks at Stripe for a payment of an account this server was never told
 * about. True when there is one: the account now has its plan, or will once the
 * money is there. Throws when Stripe cannot be asked. Must not be called behind
 * the billing lock.
 */
export const recoverStripeSubscription = async (
  database: Database,
  accountId: string
): Promise<boolean> => {
  const { data } = await requestStripe('GET', 'subscriptions/search', Found, {
    // Account ids are UUIDs; anything else must not reach the query.
    query: `metadata['accountId']:'${accountId.replace(/[^\w-]/g, '')}'`,
    limit: 100
  })
  // All of them: of two, one is paid back.
  let isFound = false
  for (const subscription of data.filter(isLive)) {
    if (await syncStripeSubscription(database, subscription.id)) isFound = true
  }
  return isFound
}

const CheckoutSession = z.object({
  client_reference_id: z.string().nullish(),
  subscription: reference
})

const getCheckout = async (id: string) => {
  try {
    return await requestStripe(
      'GET',
      `checkout/sessions/${encodeURIComponent(id)}`,
      CheckoutSession
    )
  } catch (error) {
    if (error instanceof StripeError && error.status === 404) return null
    throw error
  }
}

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
  const session = checkoutId ? await getCheckout(checkoutId) : null
  if (session?.client_reference_id === accountId && session.subscription) {
    await syncStripeSubscription(database, session.subscription)
  } else {
    const row = await database.getBillingSubscription({ accountId })
    if (row?.provider === 'stripe' && row.providerSubscriptionId) {
      await syncStripeSubscription(database, row.providerSubscriptionId)
    }
  }
  const row = await database.getBillingSubscription({ accountId })
  if (!row || holdsPlan(row)) return
  // Paid, but the word of it never came, and what was asked about is the
  // subscription from before.
  await recoverStripeSubscription(database, accountId)
}
