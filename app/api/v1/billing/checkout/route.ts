import { z } from 'zod'

import {
  billingRoute,
  refuseBilling
} from '@/lib/services/billing/billingRoute'
import { BILLING_INTERVALS } from '@/lib/services/billing/plans'
import { createCheckout } from '@/lib/services/billing/stripe/checkout'
import { CheckoutChoiceRequest } from '@/lib/services/billing/stripe/priceTerms'
import { HTTP_STATUS } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CheckoutRequest = z.object({
  interval: z.enum(BILLING_INTERVALS),
  choice: CheckoutChoiceRequest.optional()
})

const REFUSALS = {
  'no-plan': [HTTP_STATUS.NOT_FOUND, 'This account has no plan to pay for.'],
  paid: [HTTP_STATUS.CONFLICT, 'This plan is already paid.'],
  deleting: [HTTP_STATUS.CONFLICT, 'This account is being deleted.'],
  'not-set-up': [
    HTTP_STATUS.SERVICE_UNAVAILABLE,
    'This plan cannot be paid for right now.'
  ]
} as const

/** Answers with the address of the page to pay on. */
export const POST = traceApiRoute(
  'createBillingCheckout',
  billingRoute(async (req, { database, currentActor }) => {
    const parsed = CheckoutRequest.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return refuseBilling(
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
        'interval must be month or year, and choice must be valid'
      )
    }
    const result = await createCheckout(
      database,
      currentActor,
      parsed.data.interval,
      parsed.data.choice
    )
    if ('url' in result) return { data: { url: result.url } }
    const [status, error] = REFUSALS[result.refused]
    return refuseBilling(status, error)
  })
)
