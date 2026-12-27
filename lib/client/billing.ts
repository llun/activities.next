import type { BillingAccess } from '@/lib/services/billing/access'
import type { BillingInterval, PlanPrice } from '@/lib/services/billing/plans'
import { getCheckoutChoice } from '@/lib/services/billing/priceTerms'

import { throwApiError } from './http'

const post = async (path: string, body: object, fallback: string) => {
  const response = await fetch(`/api/v1/billing/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!response.ok) await throwApiError(response, fallback)
  return response.json()
}

/** The address of the page to pay the account's plan on. */
export const createBillingCheckout = async (
  interval: BillingInterval
): Promise<string> =>
  (
    await post(
      'checkout',
      { interval, choice: getCheckoutChoice() },
      "Couldn't open the payment page"
    )
  ).url

/** The address of the page to change the card, see invoices or cancel on. */
export const createBillingPortal = async (): Promise<string> =>
  (await post('portal', {}, "Couldn't open the payment page")).url

/** Has the server ask what was paid; answers with what the account may do. */
export const refreshBilling = async (
  checkoutId?: string
): Promise<BillingAccess> =>
  (
    await post(
      'refresh',
      checkoutId ? { checkout_id: checkoutId } : {},
      "Couldn't check your payment"
    )
  ).access

export type StorageQuote = {
  /** What to pay for the rest of the period; null when nothing is due. */
  due: PlanPrice | null
  quotedAt: number
}

/** What it costs right now to have this many steps of extra storage. */
export const quoteExtraStorage = async (
  steps: number
): Promise<StorageQuote> => {
  const { due, quoted_at: quotedAt } = await post(
    'storage/quote',
    { steps },
    "Couldn't look up the price"
  )
  return { due, quotedAt }
}

/**
 * Buys or gives up extra storage. Answers with the address to pay on when the
 * card asks for something, and null when all is done.
 */
export const changeExtraStorage = async ({
  steps,
  from,
  quotedAt
}: {
  steps: number
  /** The steps the member had when they chose. */
  from: number
  /** From the quote; not needed for less storage, which costs nothing. */
  quotedAt?: number
}): Promise<string | null> =>
  (
    await post(
      'storage',
      { steps, from, quoted_at: quotedAt },
      "Couldn't change your storage"
    )
  ).url
