import { z } from 'zod'

import {
  billingRoute,
  refuseBilling
} from '@/lib/services/billing/billingRoute'
import { getAccountEntitlements } from '@/lib/services/billing/entitlements'
import { refreshStripeSubscription } from '@/lib/services/billing/stripe/syncSubscription'
import { HTTP_STATUS } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const RefreshRequest = z.object({
  // The one Stripe put in the address it sent the member back to.
  checkout_id: z
    .string()
    .regex(/^cs_\w{1,250}$/)
    .optional()
})

/** Asks Stripe what was paid, and answers with the plan as it is then. */
export const POST = traceApiRoute(
  'refreshBilling',
  billingRoute(
    async (req, { database, accountId }) => {
      const parsed = RefreshRequest.safeParse(
        await req.json().catch(() => ({}))
      )
      if (!parsed.success) {
        return refuseBilling(
          HTTP_STATUS.UNPROCESSABLE_ENTITY,
          'checkout_id is not one'
        )
      }
      await refreshStripeSubscription(
        database,
        accountId,
        parsed.data.checkout_id
      )
      const { plan, access } = await getAccountEntitlements(database, accountId)
      return { data: { plan, access } }
    },
    { allowModerationBlocked: true }
  )
)
