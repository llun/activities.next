import type { BillingAccess } from '@/lib/services/billing/access'
import type { BillingInterval } from '@/lib/services/billing/plans'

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
  (await post('checkout', { interval }, "Couldn't open the payment page")).url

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
