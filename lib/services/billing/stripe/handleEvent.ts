import { z } from 'zod'

import type { Database } from '@/lib/database/types'

import { isOfAnotherServer, syncStripeSubscription } from './syncSubscription'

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
const Checkout = z.object({
  subscription: reference,
  client_reference_id: z.string().nullish(),
  metadata: z.record(z.string(), z.string()).nullish()
})
const Invoice = z.object({
  parent: z
    .object({
      subscription_details: z.object({ subscription: reference }).nullish()
    })
    .nullish()
})

type Subject = {
  subscriptionId: string | null | undefined
  buyerAccountId?: string | null
}

// Which subscription the event is about. What the event says about it is not
// used: events arrive late, twice and out of order.
const getSubject = ({ type, data }: StripeEvent): Subject | null => {
  if (type.startsWith('customer.subscription.')) {
    return { subscriptionId: Subscription.parse(data.object).id }
  }
  if (type.startsWith('checkout.session.')) {
    const session = Checkout.parse(data.object)
    if (isOfAnotherServer(session.metadata)) return null
    return {
      subscriptionId: session.subscription,
      buyerAccountId: session.client_reference_id
    }
  }
  if (type.startsWith('invoice.')) {
    const { parent } = Invoice.parse(data.object)
    return { subscriptionId: parent?.subscription_details?.subscription }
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
  const subject = getSubject(event)
  if (!subject?.subscriptionId) return null
  return syncStripeSubscription(
    database,
    subject.subscriptionId,
    subject.buyerAccountId
  )
}
