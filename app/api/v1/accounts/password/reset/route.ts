import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH
} from '@/lib/services/auth/constants'
import { hashPassword } from '@/lib/services/auth/passwordHash'
import { hashPasswordResetCode } from '@/lib/services/auth/passwordResetCode'
import { checkPasswordResetRateLimit } from '@/lib/services/auth/routeRateLimits'
import {
  SMALL_REQUEST_BODY_MAX_BYTES,
  isRequestBodyTooLargeError,
  readRequestTextWithLimit
} from '@/lib/utils/boundedRequestBody'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  ERROR_422,
  ERROR_500,
  HTTP_STATUS,
  apiCorsError,
  apiRateLimitedResponse,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const ResetPasswordRequest = z.object({
  code: z.string().min(1),
  newPassword: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH)
})

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const POST = traceApiRoute(
  'resetPassword',
  async (request: NextRequest) => {
    const database = getDatabase()
    if (!database) {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: ERROR_500,
        responseStatusCode: 500
      })
    }

    const rateLimit = await checkPasswordResetRateLimit(request).catch(
      (error) => {
        logger.error(
          { err: toLoggableError(error) },
          'Failed to check the password reset rate limit'
        )
        return null
      }
    )
    if (!rateLimit) {
      return apiCorsError(
        request,
        CORS_HEADERS,
        HTTP_STATUS.INTERNAL_SERVER_ERROR
      )
    }
    if (!rateLimit.allowed) {
      return apiRateLimitedResponse(
        request,
        rateLimit.retryAfterSeconds,
        CORS_HEADERS
      )
    }

    let body: unknown
    try {
      // Unauthenticated: bound the body before it is buffered and parsed.
      body = JSON.parse(
        await readRequestTextWithLimit(request, SMALL_REQUEST_BODY_MAX_BYTES)
      )
    } catch (error) {
      if (isRequestBodyTooLargeError(error)) {
        return apiCorsError(
          request,
          CORS_HEADERS,
          HTTP_STATUS.PAYLOAD_TOO_LARGE
        )
      }
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const parsed = ResetPasswordRequest.safeParse(body)
    if (!parsed.success) {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: ERROR_422,
        responseStatusCode: 422
      })
    }

    try {
      const { code, newPassword } = parsed.data
      const passwordResetCode = hashPasswordResetCode(code)
      const accountId = await database.validatePasswordResetCode({
        passwordResetCode
      })

      if (!accountId) {
        return apiResponse({
          req: request,
          allowedMethods: CORS_HEADERS,
          data: { error: 'Invalid or expired reset code' },
          responseStatusCode: 400
        })
      }

      const newPasswordHash = await hashPassword(newPassword)

      const account = await database.resetPasswordWithCode({
        accountId,
        passwordResetCode,
        newPasswordHash
      })

      if (!account) {
        return apiResponse({
          req: request,
          allowedMethods: CORS_HEADERS,
          data: { error: 'Invalid or expired reset code' },
          responseStatusCode: 400
        })
      }

      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: { success: true, message: 'Password reset successfully' },
        responseStatusCode: 200
      })
    } catch (error) {
      logger.error({ message: 'Failed to reset password', error })
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: { error: 'Failed to reset password' },
        responseStatusCode: 500
      })
    }
  }
)
