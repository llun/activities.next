import {
  billingRoute,
  refuseBilling
} from '@/lib/services/billing/billingRoute'
import { createPortalUrl } from '@/lib/services/billing/stripe/checkout'
import { HTTP_STATUS } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

/** Answers with the address of the page to change the card or cancel on. */
export const POST = traceApiRoute(
  'createBillingPortal',
  billingRoute(
    async (_req, { database, currentActor }) => {
      const url = await createPortalUrl(database, currentActor)
      return url
        ? { data: { url } }
        : refuseBilling(
            HTTP_STATUS.NOT_FOUND,
            'Nothing was paid for this account yet.'
          )
    },
    { allowModerationBlocked: true }
  )
)
