// POST /api/v1/accounts/confirmation/request: the signed-out "send the
// confirmation email again" form (/auth/confirmation/new). Not a Mastodon
// endpoint; Mastodon's web equivalent is its "Didn't receive confirmation
// instructions?" page, and it answers the same way.
//
// An account awaiting confirmation cannot sign in (`canCreateSessionForAccount`)
// and so cannot reach the bearer resend, `POST /api/v1/emails/confirmations`.
// This route needs no credential, so it gives nothing away: every well-formed
// request gets the same 200 and message, whether the address belongs to a
// pending account, a confirmed one or none. It never changes an address and
// never mints a code: it re-sends the code the account already holds, to the
// address the account already has, and only while
// `isAccountConfirmationPending` says the account is waiting.
import { NextRequest, after } from 'next/server'
import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { sendConfirmationEmail } from '@/lib/services/accounts/sendConfirmationEmail'
import {
  checkEmailConfirmationAccountRateLimit,
  checkEmailConfirmationIpRateLimit
} from '@/lib/services/auth/routeRateLimits'
import {
  isAccountApprovalPending,
  isAccountConfirmationPending
} from '@/lib/services/guards/accountState'
import {
  SMALL_REQUEST_BODY_MAX_BYTES,
  isRequestBodyTooLargeError,
  readRequestTextWithLimit
} from '@/lib/utils/boundedRequestBody'
import { getReturnPath } from '@/lib/utils/getReturnPath'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  ERROR_413,
  ERROR_500,
  StatusCode,
  apiRateLimitedResponse,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const ConfirmationEmailRequest = z.object({
  // Normalized to lowercase so the lookup matches the canonical stored email
  // however it was typed. See normalizeEmail.
  email: z.string().trim().toLowerCase().email().max(255),
  // The page to come back to; anything `getReturnPath` refuses is dropped.
  redirectBack: z.string().optional().catch(undefined)
})

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]
export const CONFIRMATION_REQUEST_MESSAGE =
  'If an account is waiting for confirmation at that address, we sent the email again.'

export const OPTIONS = defaultOptions(CORS_HEADERS)

const respond = (req: NextRequest, status: StatusCode, data: object) =>
  apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data,
    responseStatusCode: status
  })

const sent = (req: NextRequest) =>
  respond(req, 200, { message: CONFIRMATION_REQUEST_MESSAGE })

type Database = NonNullable<ReturnType<typeof getDatabase>>
type PendingAccount = NonNullable<
  Awaited<ReturnType<Database['getAccountFromEmail']>>
>

const resend = async (
  database: Database,
  account: PendingAccount,
  redirectBack: string | undefined
) => {
  // A pending account always holds a code; this only narrows the type.
  const { verificationCode } = account
  if (!verificationCode) return
  try {
    // The per-account budget is spent silently: a 429 would say the address
    // has an account.
    const byAccount = await checkEmailConfirmationAccountRateLimit(account.id)
    if (!byAccount.allowed) {
      logger.info(
        { accountId: account.id },
        'Confirmation email not re-sent: the account is over its limit'
      )
      return
    }

    // The link goes to the domain of the account's first profile, as the
    // email sent at sign-up did (see sendConfirmationEmail).
    const [actor] = await database.getActorsForAccount({
      accountId: account.id
    })
    await sendConfirmationEmail({
      database,
      recipient: account.email,
      verificationCode,
      actorDomain: actor?.domain ?? null,
      // As at sign-up: an account that has to pay goes to the pay page first.
      returnPath: isAccountApprovalPending(account)
        ? undefined
        : getReturnPath(redirectBack)
    })
  } catch (error) {
    // Logged, not reported: the answer has already gone, and the person can
    // ask again.
    logger.error(
      { err: toLoggableError(error), accountId: account.id },
      'Failed to re-send the confirmation email'
    )
  }
}

export const POST = traceApiRoute(
  'requestConfirmationEmail',
  async (request: NextRequest) => {
    const database = getDatabase()
    if (!database) return respond(request, 500, ERROR_500)

    const rateLimit = await checkEmailConfirmationIpRateLimit(request).catch(
      (error) => {
        logger.error(
          { err: toLoggableError(error) },
          'Failed to check the email confirmation rate limit'
        )
        return null
      }
    )
    if (!rateLimit) return respond(request, 500, ERROR_500)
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
        return respond(request, 413, ERROR_413)
      }
      return respond(request, 400, ERROR_400)
    }
    const parsed = ConfirmationEmailRequest.safeParse(body)
    if (!parsed.success) return respond(request, 400, ERROR_400)

    // Without email delivery no account is ever left waiting for a link.
    if (!getConfig().email) return sent(request)

    try {
      const account = await database.getAccountFromEmail({
        email: parsed.data.email
      })
      if (
        !account ||
        account.disabledAt ||
        !isAccountConfirmationPending(account)
      ) {
        return sent(request)
      }

      // Everything past the lookup runs after the answer is sent, so a pending
      // account (a rate-limit write and a mail round trip) answers as fast as
      // an unknown address and the timing says nothing either.
      after(() => resend(database, account, parsed.data.redirectBack))
    } catch (error) {
      logger.error(
        { err: toLoggableError(error) },
        'Failed to look up the account for a confirmation email'
      )
    }
    return sent(request)
  }
)
