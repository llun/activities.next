import type { NextRequest } from 'next/server'

import { getBillingConfig } from '@/lib/config/billing'
import type { Database } from '@/lib/database/types'
import { checkBillingRateLimit } from '@/lib/services/auth/routeRateLimits'
import { ImportLockTimeoutError } from '@/lib/services/fitness-files/importLock'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import type { Actor } from '@/lib/types/domain/actor'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  HTTP_STATUS,
  type StatusCode,
  apiRateLimitedResponse,
  apiResponse
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { StripeError } from './stripe/request'

const METHODS = [HttpMethod.enum.POST]

export type BillingAnswer = { data: object; status?: StatusCode }

export const refuseBilling = (
  status: StatusCode,
  error: string
): BillingAnswer => ({ data: { error }, status })

/**
 * A route the member manages the own plan through: signed in on the web, and
 * asking Stripe something on every call, so limited in how often. An account
 * that has not paid yet gets through, as this is where it pays. A suspended
 * member gets through where `allowModerationBlocked` says so: who cannot use
 * the account must still be able to stop paying for it.
 */
export const billingRoute = (
  handle: (
    req: NextRequest,
    context: { database: Database; currentActor: Actor; accountId: string }
  ) => Promise<BillingAnswer>,
  options: { allowModerationBlocked?: boolean } = {}
) =>
  AuthenticatedGuard(
    async (req, { database, currentActor }) => {
      const answer = ({ data, status = HTTP_STATUS.OK }: BillingAnswer) => {
        const response = apiResponse({
          req,
          allowedMethods: METHODS,
          data,
          responseStatusCode: status
        })
        // The addresses Stripe answers with open this member's payment pages.
        response.headers.set('Cache-Control', 'no-store')
        return response
      }

      const accountId = currentActor.account?.id
      if (!accountId || !getBillingConfig().secretKey) {
        return answer(refuseBilling(HTTP_STATUS.NOT_FOUND, 'Not Found'))
      }
      const rateLimit = await checkBillingRateLimit(req, accountId)
      if (!rateLimit.allowed) {
        return apiRateLimitedResponse(req, rateLimit.retryAfterSeconds, METHODS)
      }
      try {
        return answer(await handle(req, { database, currentActor, accountId }))
      } catch (error) {
        if (error instanceof ImportLockTimeoutError) {
          return answer(
            refuseBilling(
              HTTP_STATUS.CONFLICT,
              'Your plan is being updated. Try again in a moment.'
            )
          )
        }
        if (!(error instanceof StripeError)) throw error
        logger.error({
          message: 'A member could not manage the plan',
          accountId,
          err: toLoggableError(error)
        })
        return answer(
          refuseBilling(
            HTTP_STATUS.BAD_GATEWAY,
            'The payment provider did not answer. Try again in a few minutes.'
          )
        )
      }
    },
    { ...options, allowUnpaidAccount: true }
  )
