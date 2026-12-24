import { z } from 'zod'

import {
  billingRoute,
  refuseBilling,
  refuseExtraStorage
} from '@/lib/services/billing/billingRoute'
import { MAX_EXTRA_STORAGE_STEPS } from '@/lib/services/billing/plans'
import { changeExtraStorage } from '@/lib/services/billing/stripe/extraStorage'
import { isActorModerationBlocked } from '@/lib/services/guards/accountState'
import { HTTP_STATUS } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const steps = z.number().int().min(0).max(MAX_EXTRA_STORAGE_STEPS)
const StorageRequest = z.object({
  steps,
  // What the member saw: the steps they had and, when there is something to
  // pay, when the price was worked out.
  from: steps,
  quoted_at: z.number().int().positive().optional()
})

/**
 * Buys or gives up extra storage. Answers with the address to pay on when the
 * payment needs the member, and null when all is done.
 */
export const POST = traceApiRoute(
  'changeExtraStorage',
  billingRoute(
    async (req, { database, currentActor, accountId }) => {
      const parsed = StorageRequest.safeParse(
        await req.json().catch(() => null)
      )
      if (!parsed.success) {
        return refuseBilling(
          HTTP_STATUS.UNPROCESSABLE_ENTITY,
          `steps must be a whole number from 0 to ${MAX_EXTRA_STORAGE_STEPS}`
        )
      }
      const { quoted_at: quotedAt, ...change } = parsed.data
      // Who cannot use the account can stop paying for this, but not buy more.
      if (
        change.steps > change.from &&
        isActorModerationBlocked(currentActor)
      ) {
        return refuseBilling(HTTP_STATUS.FORBIDDEN, 'Forbidden')
      }
      const result = await changeExtraStorage(database, accountId, {
        ...change,
        quotedAt
      })
      if ('refused' in result) return refuseExtraStorage(result.refused)
      return { data: { url: result.payUrl } }
    },
    { allowModerationBlocked: true }
  )
)
