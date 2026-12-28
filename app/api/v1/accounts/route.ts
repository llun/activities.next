import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { localizeAccounts } from '@/lib/services/accounts/localizeAccount'
import { registerAccount } from '@/lib/services/accounts/registerAccount'
import {
  checkDomainSignUpRateLimit,
  checkSignUpRateLimit
} from '@/lib/services/auth/routeRateLimits'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { resolveSignUpDomain } from '@/lib/services/domains/signUpDomain'
import {
  OAuthAppGuard,
  corsErrorResponse,
  isBearerAuthorizationHeader
} from '@/lib/services/guards/OAuthGuard'
import { getRedirectUrl } from '@/lib/services/guards/getRedirectUrl'
import { headerHost } from '@/lib/services/guards/headerHost'
import { resolveActorIdParams } from '@/lib/services/mastodon/resolveClientId'
import { issueAccessToken } from '@/lib/services/oauth/issueAccessToken'
import { Scope } from '@/lib/types/database/operations'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import {
  SMALL_REQUEST_BODY_MAX_BYTES,
  isRequestBodyTooLargeError
} from '@/lib/utils/boundedRequestBody'
import { getRequestBody } from '@/lib/utils/getRequestBody'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_500,
  HTTP_STATUS,
  apiCorsError,
  apiRateLimitedResponse,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { withRedirectBack } from '@/lib/utils/signInHref'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

import { CreateAccountRequest } from './types'

const MAIN_ERROR_MESSAGE = 'Validation failed'
// Sent by the sign-up page's script (lib/client/accountSettings.ts signUp).
const SIGN_UP_FORM_HEADER = 'x-sign-up-form'

// Mastodon's answer when `agreement` was not accepted (User validates
// `agreement` with `acceptance`), shared by both sign-up paths.
const AGREEMENT_REQUIRED_ERROR = {
  error: `${MAIN_ERROR_MESSAGE}: Agreement must be accepted`,
  details: {
    agreement: [
      {
        error: 'ERR_ACCEPTED',
        description: 'Agreement must be accepted'
      }
    ]
  }
}
const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.GET,
  HttpMethod.enum.POST
]

// Upper bound on how many accounts a single batch request may ask about.
// Mastodon does not document a cap, and this endpoint is intentionally
// unauthenticated, so dedupe + truncate the way familiar_followers does rather
// than letting a header-sized id list drive the per-request work. Exported so
// the route test can exercise the truncation.
export const MAX_BATCH_ACCOUNTS = 100

export const OPTIONS = defaultOptions(CORS_HEADERS)

// GET /api/v1/accounts — fetch multiple accounts by id.
// https://docs.joinmastodon.org/methods/accounts/#index
//
// Intentionally public (no OAuthGuard), matching the Mastodon spec which lists
// this index endpoint as public. The single-account endpoint
// (`app/api/v1/accounts/[id]/route.ts`) requires `read` because it also serves
// the authenticated client UI, but the data returned here is the same
// already-public actor profile exposed over ActivityPub, WebFinger, and the
// public profile pages, so requiring auth would diverge from Mastodon without
// protecting anything that is not already public.
export const GET = traceApiRoute(
  'getAccounts',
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

    const url = new URL(request.url)
    // Deduplicate and bound the requested ids: this endpoint is public, and an
    // id list that fits in a request header would otherwise drive an unbounded
    // number of lookups.
    const encodedIds = Array.from(
      new Set(
        [
          ...url.searchParams.getAll('id[]'),
          ...url.searchParams.getAll('id')
        ].filter(Boolean)
      )
    ).slice(0, MAX_BATCH_ACCOUNTS)

    if (encodedIds.length === 0) {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: []
      })
    }

    // One batched publicId lookup for the whole list, not one per id.
    // Bluesky accounts are for signed-in viewers (GET /api/v1/accounts/:id);
    // this public endpoint leaves them out.
    const ids = (await resolveActorIdParams(database, encodedIds)).filter(
      (id) => !isBlueskyId(id)
    )
    const accounts = await database.getMastodonActorsFromIds({ ids })

    return apiResponse({
      req: request,
      allowedMethods: CORS_HEADERS,
      data: localizeAccounts(accounts, headerHost(request.headers))
    })
  }
)

// Detects a non-bearer Mastodon API client (vs. the HTML web sign-up form). The
// web form is a browser navigation that always sends `Accept: text/html`; any
// request that does not accept HTML — including form-encoded API registrations
// with `Accept: */*` — or that sends a JSON content type is treated as an API
// client. Bearer-authenticated requests are handled separately (real API
// registration), so they are intentionally not matched here. Non-bearer API
// clients are still declined: Mastodon registration needs an app access token,
// which they did not send.
const isApiClient = (request: NextRequest): boolean => {
  const contentType = request.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) return true

  const accept = request.headers.get('accept') ?? ''
  return !accept.includes('text/html')
}

// Mastodon's "Register an account" body. Extends the web-form schema (keeping
// the reserved-username and email/password validation, and its optional
// `agreement`, so a missing value yields the dedicated ERR_ACCEPTED error below
// rather than a generic schema failure) with the API-only `locale`/`reason`
// fields.
const RegisterApiRequest = CreateAccountRequest.extend({
  locale: z.string().optional(),
  reason: z.string().max(5000).optional()
})

// POST /api/v1/accounts with a Bearer app token — registers an account and
// returns a user access token bound to it (Mastodon's documented behavior).
// Requires `write:accounts` (satisfied by the aggregate `write`) and an app
// (client_credentials) token: a user-bound token must not mint another
// account's token, so a token issued for a user is rejected with 403.
//
// "Issued for a user" is `userId`, NOT `currentActor` — see
// `AuthenticatedAppApiHandle`'s `userId` field for why the two disagree. Read
// as an app token, such a user could mint accounts.
const registerViaApi = OAuthAppGuard(
  [Scope.enum['write:accounts']],
  async (req, { client, userId, grantedScopes, database }) => {
    if (userId !== null || !client) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { error: 'This method requires an app access token' },
        responseStatusCode: 403
      })
    }

    // Gate before parsing the body so a closed server returns 403 even when the
    // body is malformed, matching Mastodon's check_enabled_registrations (which
    // runs as a before_action) and the web-form path. registerAccount() also
    // re-checks registrationOpen, so the registration_closed result branch below
    // remains a defensive fallback.
    // Refresh first: `headerHost` trusts the visited host from the snapshot,
    // and a stale one would hand an added domain's sign-up to the primary.
    await ensureServedDomainsFresh()
    const host = headerHost(req.headers)
    if (!(await resolveSignUpDomain(database, host)).open) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { error: 'Registration is closed' },
        responseStatusCode: 403
      })
    }

    let body: Record<string, unknown>
    try {
      body = await getRequestBody(req, {
        maxBytes: SMALL_REQUEST_BODY_MAX_BYTES
      })
    } catch (error) {
      if (isRequestBodyTooLargeError(error)) {
        return apiCorsError(req, CORS_HEADERS, HTTP_STATUS.PAYLOAD_TOO_LARGE)
      }
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { error: MAIN_ERROR_MESSAGE },
        responseStatusCode: 422
      })
    }

    const content = RegisterApiRequest.safeParse(body)
    if (!content.success) {
      // Mastodon's `details` is a flat field -> errors map, so return only
      // fieldErrors (dropping flatten()'s separate formErrors bucket).
      const { fieldErrors } = content.error.flatten((issue) => ({
        error: 'ERR_INVALID',
        description: issue.message
      }))
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { error: MAIN_ERROR_MESSAGE, details: fieldErrors },
        responseStatusCode: 422
      })
    }

    const form = content.data
    // Mastodon requires `agreement` on every API registration, whether or not
    // the server has terms; the web form needs it only when there are some.
    if (form.agreement !== true) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: AGREEMENT_REQUIRED_ERROR,
        responseStatusCode: 422
      })
    }

    const result = await registerAccount({
      database,
      username: form.username,
      email: form.email,
      password: form.password,
      name: form.name,
      host,
      agreement: true,
      checkAddressLimit: (params) => checkDomainSignUpRateLimit(req, params)
    })
    if (result.type === 'too_many_sign_ups') {
      return apiRateLimitedResponse(req, result.retryAfterSeconds, CORS_HEADERS)
    }

    if (result.type === 'registration_closed') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { error: 'Registration is closed' },
        responseStatusCode: 403
      })
    }

    if (result.type === 'email_not_allowed') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { error: 'Email is not allowed to register on this server' },
        responseStatusCode: 403
      })
    }

    // Unreachable while the check above stands; kept so the result handling
    // stays exhaustive.
    if (result.type === 'agreement_required') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: AGREEMENT_REQUIRED_ERROR,
        responseStatusCode: 422
      })
    }

    if (result.type === 'validation_failed') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { error: MAIN_ERROR_MESSAGE, details: result.details },
        responseStatusCode: 422
      })
    }

    // registerAccount returns the new account's actor id (the id OAuthGuard
    // resolves the request actor from), so the issued token authenticates as
    // the freshly created user without an extra lookup.
    const issued = await issueAccessToken({
      database,
      clientId: client.clientId,
      accountId: result.accountId,
      actorId: result.actorId,
      scopes: grantedScopes
    })

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: {
        access_token: issued.token,
        token_type: 'Bearer',
        scope: issued.scopes.join(' '),
        created_at: Math.floor(issued.createdAt / 1000)
      }
    })
  },
  { errorResponse: corsErrorResponse(CORS_HEADERS) }
)

export const POST = traceApiRoute(
  'createAccount',
  async (request: NextRequest, context) => {
    const database = getDatabase()
    if (!database) {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: ERROR_500,
        responseStatusCode: 500
      })
    }

    // Mastodon's throttle_sign_up_attempts (25 / 5 min per IP), on both the
    // web form and the Bearer API path; counted only behind a trusted proxy.
    // A limiter database error fails closed: the route answers 500 rather than
    // letting the request through without a limit.
    const rateLimit = await checkSignUpRateLimit(request).catch((error) => {
      logger.error(
        { err: toLoggableError(error) },
        'Failed to check the sign-up rate limit'
      )
      return null
    })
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

    // A Bearer token marks a Mastodon API registration: validate the app token
    // and return a user access token bound to the new account.
    if (isBearerAuthorizationHeader(request.headers.get('authorization'))) {
      return registerViaApi(request, context)
    }

    // Non-bearer API clients (JSON / non-HTML Accept) can't register: Mastodon
    // requires an app access token, which they did not send. Decline cleanly
    // *before* creating anything — returning the web-form 303 redirect would
    // leave them with an account they cannot authenticate.
    if (isApiClient(request)) {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: {
          error: 'Account registration via the API requires an app access token'
        },
        responseStatusCode: 501
      })
    }

    // Guard before parsing the body: a closed server must return 403 even when
    // the body is malformed, preserving the historical response ordering.
    // registerAccount() also checks registrationOpen so it is safe to call as a
    // standalone service; the registration_closed branch in the result handler
    // below is a defensive fallback for that standalone-caller scenario.
    // Refresh first, as above.
    await ensureServedDomainsFresh()
    const host = headerHost(request.headers)
    if (!(await resolveSignUpDomain(database, host)).open) {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: { error: 'Registration is closed' },
        responseStatusCode: 403
      })
    }

    // The web sign-up form posts urlencoded/multipart form data.
    let body: Record<string, unknown>
    try {
      body = await getRequestBody(request, {
        maxBytes: SMALL_REQUEST_BODY_MAX_BYTES
      })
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
        data: { error: MAIN_ERROR_MESSAGE },
        responseStatusCode: 422
      })
    }
    const content = CreateAccountRequest.safeParse(body)
    if (!content.success) {
      const { fieldErrors } = content.error.flatten((issue) => ({
        error: 'ERR_INVALID',
        description: issue.message
      }))
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: { error: MAIN_ERROR_MESSAGE, details: fieldErrors },
        responseStatusCode: 422
      })
    }

    const form = content.data
    const result = await registerAccount({
      database,
      username: form.username,
      email: form.email,
      password: form.password,
      name: form.name,
      host,
      agreement: form.agreement,
      billingInterval: form.billing_interval,
      checkAddressLimit: (params) =>
        checkDomainSignUpRateLimit(request, params),
      returnPath: form.redirectBack
    })
    if (result.type === 'too_many_sign_ups') {
      return apiRateLimitedResponse(
        request,
        result.retryAfterSeconds,
        CORS_HEADERS
      )
    }

    // Defensive fallback: the early gate above normally prevents this branch
    // from being reached in the web-form flow, but registerAccount() re-checks
    // registrationOpen internally for standalone callers. Keeping this branch
    // makes the result-union handler exhaustive and avoids a silent gap if the
    // early gate is ever removed or bypassed.
    if (result.type === 'registration_closed') {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: { error: 'Registration is closed' },
        responseStatusCode: 403
      })
    }

    if (result.type === 'email_not_allowed') {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: {
          error: MAIN_ERROR_MESSAGE,
          details: {
            email: [
              {
                error: 'ERR_BLOCKED',
                description: 'Email is not allowed to register on this server'
              }
            ]
          }
        },
        responseStatusCode: 422
      })
    }

    // The domain has a terms of service or privacy policy and the form's
    // agreement checkbox was not ticked.
    if (result.type === 'agreement_required') {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: AGREEMENT_REQUIRED_ERROR,
        responseStatusCode: 422
      })
    }

    if (result.type === 'validation_failed') {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: { error: MAIN_ERROR_MESSAGE, details: result.details },
        responseStatusCode: 422
      })
    }

    // With email delivery the account waits for its confirmation link
    // (registerAccount just sent it), so the next page says to check email;
    // without it the account is ready, and sign-in says so.
    const next = withRedirectBack(
      getConfig().email
        ? '/auth/signup/check-email'
        : '/auth/signin?signedUp=1',
      result.returnPath
    )
    // The sign-up page's script asks for the page by name rather than
    // following a redirect: the redirect's absolute https URL fails to load
    // on an http origin (a dev server), which would report a created account
    // as a failure.
    if (request.headers.get(SIGN_UP_FORM_HEADER) === '1') {
      return apiResponse({
        req: request,
        allowedMethods: CORS_HEADERS,
        data: { next },
        responseStatusCode: 200
      })
    }
    return Response.redirect(getRedirectUrl(request, next), 303)
  }
)
