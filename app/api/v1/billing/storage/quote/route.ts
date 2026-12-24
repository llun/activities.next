import { z } from 'zod'

import { checkBillingQuoteRateLimit } from '@/lib/services/auth/routeRateLimits'
import {
  billingRoute,
  refuseBilling,
  refuseExtraStorage
} from '@/lib/services/billing/billingRoute'
import { MAX_EXTRA_STORAGE_STEPS } from '@/lib/services/billing/plans'
import { quoteExtraStorage } from '@/lib/services/billing/stripe/extraStorage'
import { HTTP_STATUS } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const QuoteRequest = z.object({
  steps: z.number().int().min(0).max(MAX_EXTRA_STORAGE_STEPS)
})

/** What having this many steps of extra storage costs right now. */
export const POST = traceApiRoute(
  'quoteExtraStorage',
  billingRoute(
    async (req, { database, accountId }) => {
      const parsed = QuoteRequest.safeParse(await req.json().catch(() => null))
      if (!parsed.success) {
        return refuseBilling(
          HTTP_STATUS.UNPROCESSABLE_ENTITY,
          `steps must be a whole number from 0 to ${MAX_EXTRA_STORAGE_STEPS}`
        )
      }
      const { steps } = parsed.data
      const quote = await quoteExtraStorage(database, accountId, steps)
      if ('refused' in quote) return refuseExtraStorage(quote.refused)
      return { data: { due: quote.due, quoted_at: quote.quotedAt } }
    },
    { checkRateLimit: checkBillingQuoteRateLimit }
  )
)
