import crypto from 'crypto'
import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import {
  PASSWORD_RESET_REQUEST_COOLDOWN_MS,
  hashPasswordResetCode
} from '@/lib/services/auth/passwordResetCode'
import { checkPasswordResetRequestRateLimit } from '@/lib/services/auth/routeRateLimits'
import {
  getLocalDomainScope,
  isInLocalDomainScope
} from '@/lib/services/domains/localScope'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { sendMail } from '@/lib/services/email'
import { resolveMemberEmailIdentity } from '@/lib/services/email/sender'
import { buildResetPasswordEmail } from '@/lib/services/email/templates/resetPassword'
import { headerHost } from '@/lib/services/guards/headerHost'
import type { Account } from '@/lib/types/domain/account'
import {
  SMALL_REQUEST_BODY_MAX_BYTES,
  isRequestBodyTooLargeError,
  readRequestTextWithLimit
} from '@/lib/utils/boundedRequestBody'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  ERROR_500,
  HTTP_STATUS,
  apiCorsError,
  apiRateLimitedResponse,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const PasswordResetRequest = z.object({
  // Normalized to lowercase so the reset lookup matches the canonical stored
  // email regardless of how it was typed. See normalizeEmail.
  email: z.string().trim().toLowerCase().email().max(255)
})

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]
const SUCCESS_MESSAGE =
  'If an account exists for that email, a password reset link has been sent.'

export const OPTIONS = defaultOptions(CORS_HEADERS)

const passwordResetSuccessResponse = (req: NextRequest) =>
  apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: { success: true, message: SUCCESS_MESSAGE },
    responseStatusCode: 200
  })

// With a paid domain on this server, a reset asked for on one side is only
// mailed for an account of that side: the email names the visited domain, which
// a member of the other side must not learn about.
const isAccountOnVisitedSide = async (
  database: Database,
  account: Account,
  host: string
): Promise<boolean> => {
  const scope = await getLocalDomainScope(database, host)
  if (!scope) return true
  const actors = await database.getActorsForAccount({ accountId: account.id })
  const domains = actors.map((actor) => actor.domain)
  if (account.signUpDomain) domains.push(account.signUpDomain)
  // An account that predates the column, and has no profile, is the primary's.
  if (domains.length === 0) domains.push(getConfig().host)
  return domains.some((domain) => isInLocalDomainScope(domain, scope))
}

const badRequestResponse = (req: NextRequest) =>
  apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: ERROR_400,
    responseStatusCode: 400
  })

const internalServerErrorResponse = (req: NextRequest) =>
  apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: ERROR_500,
    responseStatusCode: 500
  })

export const POST = traceApiRoute(
  'requestPasswordReset',
  async (request: NextRequest) => {
    const database = getDatabase()
    if (!database) {
      return internalServerErrorResponse(request)
    }

    const rateLimit = await checkPasswordResetRequestRateLimit(request).catch(
      (error) => {
        logger.error(
          { err: toLoggableError(error) },
          'Failed to check the password reset request rate limit'
        )
        return null
      }
    )
    if (!rateLimit) {
      return internalServerErrorResponse(request)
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
      return badRequestResponse(request)
    }

    const parsed = PasswordResetRequest.safeParse(body)
    if (!parsed.success) {
      return badRequestResponse(request)
    }

    try {
      const { email } = parsed.data
      const config = getConfig()
      const account = await database.getAccountFromEmail({ email })

      if (account) {
        if (!config.email) {
          logger.warn(
            { email },
            'Password reset requested but email service is not configured'
          )
          return passwordResetSuccessResponse(request)
        }

        await ensureServedDomainsFresh()
        const host = headerHost(request.headers)
        if (!(await isAccountOnVisitedSide(database, account, host))) {
          logger.info(
            { accountId: account.id },
            'Password reset not issued: the account is not on the visited domain'
          )
          return passwordResetSuccessResponse(request)
        }

        const passwordResetCode = crypto.randomBytes(32).toString('base64url')
        const passwordResetCodeHash = hashPasswordResetCode(passwordResetCode)
        const previousPasswordResetCode = account.passwordResetCode ?? null
        const previousPasswordResetCodeExpiresAt =
          account.passwordResetCodeExpiresAt ?? null

        // Per-account cooldown, enforced atomically by the write: a code
        // issued within the window is neither rotated nor re-sent, and the
        // caller gets the same generic success either way.
        const saved = await database.requestPasswordReset({
          email,
          passwordResetCode: passwordResetCodeHash,
          cooldownMs: PASSWORD_RESET_REQUEST_COOLDOWN_MS
        })
        if (!saved) {
          logger.info(
            { accountId: account.id },
            'Password reset not issued: a code was issued within the cooldown or the address changed'
          )
          return passwordResetSuccessResponse(request)
        }

        try {
          // The domain the request came in on: its name, its link, its sender.
          const { brand, from } = await resolveMemberEmailIdentity(
            database,
            host
          )
          const message = buildResetPasswordEmail({
            recipientEmail: email,
            passwordResetCode,
            brand
          })
          await sendMail({
            from,
            to: [email],
            subject: message.subject,
            content: { text: message.text, html: message.html }
          })
        } catch (error) {
          logger.error(
            { email, err: toLoggableError(error) },
            'Failed to send password reset email'
          )
          try {
            const restored = await database.requestPasswordReset({
              email,
              passwordResetCode: previousPasswordResetCode,
              ...(previousPasswordResetCodeExpiresAt !== null
                ? { expiresAt: previousPasswordResetCodeExpiresAt }
                : null)
            })
            if (!restored) {
              logger.error(
                { email },
                'Failed to restore previous password reset code'
              )
              return internalServerErrorResponse(request)
            }
          } catch (error) {
            logger.error(
              { email, err: toLoggableError(error) },
              'Failed to restore previous password reset code'
            )
            return internalServerErrorResponse(request)
          }
          return passwordResetSuccessResponse(request)
        }
      }

      return passwordResetSuccessResponse(request)
    } catch (error) {
      logger.error(
        { err: toLoggableError(error) },
        'Failed to request password reset'
      )
      return internalServerErrorResponse(request)
    }
  }
)
