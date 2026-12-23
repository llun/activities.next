import { z } from 'zod'

import type { Database } from '@/lib/database/types'

import { syncStripeSubscription } from './syncSubscription'

const reference = z
  .union([z.string(), z.object({ id: z.string() }).transform(({ id }) => id)])
  .nullish()

export const StripeEvent = z.object({
  id: z.string().min(1).max(255),
  type: z.string().min(1).max(128),
  data: z.object({ object: z.unknown() })
})
export type StripeEvent = z.infer<typeof StripeEvent>

const Subscription = z.object({ id: z.string() })
const Checkout = z.object({ subscription: reference })
const Invoice = z.object({
  parent: z
    .object({
      subscription_details: z.object({ subscription: reference }).nullish()
    })
    .nullish()
})

// Which subscription the event is about. What the event says about it is not
// used: events arrive late, twice and out of order.
const getSubscriptionId = ({
  type,
  data
}: StripeEvent): string | null | undefined => {
  if (type.startsWith('customer.subscription.')) {
    return Subscription.parse(data.object).id
  }
  if (type.startsWith('checkout.session.')) {
    return Checkout.parse(data.object).subscription
  }
  if (type.startsWith('invoice.')) {
    return Invoice.parse(data.object).parent?.subscription_details?.subscription
  }
  return null
}

/**
 * Applies an event whose signature was checked. Answers with the account it
 * was for, null when it was for none.
 */
export const handleStripeEvent = async (
  database: Database,
  event: StripeEvent
): Promise<string | null> => {
  const subscriptionId = getSubscriptionId(event)
  return subscriptionId
    ? syncStripeSubscription(database, subscriptionId)
    : null
}
