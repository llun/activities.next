import { z } from 'zod'

import { buildBaseURL, getBaseURL, getConfig } from '@/lib/config'
import { getBillingConfig } from '@/lib/config/billing'
import type { Database } from '@/lib/database/types'
import {
  BILLING_PATH,
  type BillingInterval
} from '@/lib/services/billing/plans'
import type { CheckoutChoice } from '@/lib/services/billing/priceTerms'
import { getServedLinkDomain } from '@/lib/services/domains/localDomains'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import type { Actor } from '@/lib/types/domain/actor'

import { getCheckoutParams } from './priceTerms'
import { StripeError, type StripeParams, requestStripe } from './request'

// Stripe allows 30 minutes to a day.
const CHECKOUT_SECONDS = 60 * 60

const Session = z.object({ url: z.url() })

// On the domain the member knows: its sign-in is not valid on another one.
const getReturnUrl = async (actor: Actor) => {
  await ensureServedDomainsFresh()
  const domain = getServedLinkDomain(actor.domain)
  return `${domain ? buildBaseURL(domain) : getBaseURL()}${BILLING_PATH}`
}

export type CheckoutResult =
  { url: string } | { refused: 'no-plan' | 'paid' | 'deleting' | 'not-set-up' }

/**
 * Starts the payment of the account's plan on Stripe's own page. The account
 * gets the plan when Stripe says that it was paid (`syncStripeSubscription`),
 * never from this.
 */
export const createCheckout = async (
  database: Database,
  actor: Actor,
  interval: BillingInterval,
  choice?: CheckoutChoice
): Promise<CheckoutResult> => {
  const account = actor.account!
  const row = await database.getBillingSubscription({ accountId: account.id })
  if (!row) return { refused: 'no-plan' }
  if (row.status === 'active' || row.status === 'past_due') {
    return { refused: 'paid' }
  }
  const profiles = await database.getActorsForAccount({
    accountId: account.id
  })
  // Too late: its content is being removed. One only scheduled can be paid for,
  // which calls the deletion off.
  if (profiles.every(({ deletionStatus }) => deletionStatus === 'deleting')) {
    return { refused: 'deleting' }
  }
  const { prices, managedPayments } = getBillingConfig()
  const price = prices[row.plan][interval]
  if (!price) return { refused: 'not-set-up' }

  const returnUrl = await getReturnUrl(actor)
  const metadata = {
    server: getConfig().host,
    accountId: account.id,
    plan: row.plan
  }
  const { subscription_data: extra, ...added } = getCheckoutParams(choice)
  const params: StripeParams = {
    ...added,
    mode: 'subscription',
    line_items: [{ price, quantity: 1 }],
    client_reference_id: account.id,
    metadata,
    subscription_data: { ...(extra as StripeParams), metadata },
    success_url: `${returnUrl}?checkout={CHECKOUT_SESSION_ID}`,
    cancel_url: returnUrl,
    expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_SECONDS,
    ...(managedPayments ? { managed_payments: { enabled: true } } : {})
  }
  const start = (payer: StripeParams) =>
    requestStripe('POST', 'checkout/sessions', Session, { ...params, ...payer })
  const byEmail = { customer_email: account.email }
  if (!row.providerCustomerId) return start(byEmail)
  try {
    // One customer per account, whose payments are counted together.
    return await start({ customer: row.providerCustomerId })
  } catch (error) {
    // Deleted in Stripe since then.
    if (!(error instanceof StripeError) || error.code !== 'resource_missing') {
      throw error
    }
    return start(byEmail)
  }
}

/**
 * The address of Stripe's page where the member changes the card, sees the
 * invoices and cancels. Null for a member Stripe does not know.
 */
export const createPortalUrl = async (
  database: Database,
  actor: Actor
): Promise<string | null> => {
  const row = await database.getBillingSubscription({
    accountId: actor.account!.id
  })
  if (!row?.providerCustomerId) return null
  const { url } = await requestStripe(
    'POST',
    'billing_portal/sessions',
    Session,
    { customer: row.providerCustomerId, return_url: await getReturnUrl(actor) }
  )
  return url
}
