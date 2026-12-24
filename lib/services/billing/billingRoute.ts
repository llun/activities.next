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

import type { ExtraStorageRefusal } from './stripe/extraStorage'
import { StripeError } from './stripe/request'

const METHODS = [HttpMethod.enum.POST]

export type BillingAnswer = { data: object; status?: StatusCode }

export const refuseBilling = (
  status: StatusCode,
  error: string
): BillingAnswer => ({ data: { error }, status })

const STORAGE_REFUSALS: Record<ExtraStorageRefusal, [StatusCode, string]> = {
  'not-paid': [
    HTTP_STATUS.CONFLICT,
    'Extra storage can only be changed while your plan is paid and goes on.'
  ],
  'not-sold': [
    HTTP_STATUS.SERVICE_UNAVAILABLE,
    'Extra storage cannot be bought right now.'
  ],
  outdated: [
    HTTP_STATUS.CONFLICT,
    'Your storage changed since this price was shown. Reload the page and choose again.'
  ],
  waiting: [
    HTTP_STATUS.CONFLICT,
    'A payment for your storage is still open. Pay it, or wait a day until it is called off.'
  ]
}

export const refuseExtraStorage = (
  reason: ExtraStorageRefusal
): BillingAnswer => refuseBilling(...STORAGE_REFUSALS[reason])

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
  {
    checkRateLimit = checkBillingRateLimit,
    ...options
  }: {
    allowModerationBlocked?: boolean
    checkRateLimit?: typeof checkBillingRateLimit
  } = {}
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
      const rateLimit = await checkRateLimit(req, accountId)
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
