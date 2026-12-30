import { isValidIP } from '@better-auth/core/utils/ip'
import { normalizePathname } from '@better-auth/core/utils/url'
import { oauthProvider } from '@better-auth/oauth-provider'
import { passkey } from '@better-auth/passkey'
import { betterAuth } from 'better-auth'
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx
} from 'better-auth/api'
import { jwt, twoFactor } from 'better-auth/plugins'

import { getBaseURL, getConfig } from '@/lib/config'
import { DEFAULT_SERVER_SETTINGS } from '@/lib/config/serverSettings'
import { getTrustProxyIpHeadersConfig } from '@/lib/config/trustProxyIpHeaders'
import { getDatabase, getKysely } from '@/lib/database'
import { comparePassword, hashPassword } from '@/lib/services/auth/passwordHash'
import {
  checkPasswordChangeRateLimit,
  checkSignInEmailRateLimit
} from '@/lib/services/auth/routeRateLimits'
import { getActiveServedDomainNames } from '@/lib/services/domains/servedDomainSnapshot'
import type { WindowCounterResult } from '@/lib/services/gallery/lookups/rateLimit'
import { isAccountApprovalPending } from '@/lib/services/guards/accountState'
import { UsableScopes } from '@/lib/types/database/operations'
import {
  SMALL_REQUEST_BODY_MAX_BYTES,
  isRequestBodyTooLargeError,
  readRequestBodyWithLimit
} from '@/lib/utils/boundedRequestBody'
import { getTrustedClientIp } from '@/lib/utils/getTrustedClientIp'
import { logger } from '@/lib/utils/logger'
import { ERROR_413 } from '@/lib/utils/response'
import { selectAccountActor } from '@/lib/utils/selectAccountActor'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { canCreateSessionForAccount } from './canCreateSessionForAccount'
import { ConsentSession, resolveConsentReferenceId } from './consentReferenceId'
import {
  AUTH_BASE_PATH,
  AUTH_ERROR_PATH,
  OAUTH_ACCESS_TOKEN_EXPIRES_IN_SECONDS,
  OAUTH_GRANT_TYPES,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH
} from './constants'
import { kyselyAdapter } from './kyselyAdapter'
import { markSessionLive } from './liveSessions'
import { toTotpIssuer } from './totpIssuer'
import { createTrustedOriginsResolver } from './trustedOrigins'

// Internal-only header populated inside `auth.handler` after stripping any
// client-supplied copy. Driving better-auth's `advanced.ipAddress` from one
// pre-validated header keeps its IP resolution byte-for-byte aligned with
// `getTrustedClientIp` (honoring `ACTIVITIES_TRUST_PROXY_IP_HEADERS`, reading
// `cf-connecting-ip` -> `x-real-ip` -> leftmost `x-forwarded-for`, including
// multi-hop chains that better-auth's raw header parser would reject when
// `trustedProxies` is unset).
const TRUSTED_CLIENT_IP_HEADER = 'x-activities-trusted-client-ip'

// Rate-limit windows and caps. better-auth keys on `ip|path` before reading
// the request body, so its rules are per IP; the per-email sign-in limit lives
// in the `hooks.before` middleware below (`checkSignInEmailRateLimit`).
// - `/sign-in/email`: 25 attempts per 5 minutes per IP (Mastodon
//   `throttle_login_attempts/ip`: 25 / 5 min), plus 25 per hour per email
//   (Mastodon `throttle_login_attempts/email`), which needs no trusted IP.
// - 2FA challenge endpoints: the same 25 per 5 minutes per IP, so one NAT or
//   IPv6 /64 does not lock out its sixth user; the two-factor plugin's
//   per-account lockout (10 consecutive failures, 15 minutes, its defaults)
//   is what bounds guessing.
// - Other mounted better-auth endpoints under `/api/auth/*`: better-auth's
//   per-IP defaults (100 / 10 s default, 3 / 10 s on `/sign-up*`,
//   `/change-password*`, `/change-email*` and remaining `/two-factor/*` routes,
//   plus OAuth plugin per-endpoint rules). Unknown paths, and parameterised
//   endpoints such as `/callback/:id` (whose concrete pathname is the key, so
//   every `:id` would be a fresh row), return `false` so probes do not insert
//   unbounded `ip|pathname` rows into `rateLimit`.
const AUTH_GLOBAL_RATE_LIMIT = { window: 10, max: 100 } as const
const AUTH_SIGN_IN_RATE_LIMIT = { window: 300, max: 25 } as const

// Endpoints this app never uses (it serves its own `/api/v1/accounts/password/*`
// and `/api/v1/emails/confirmations` routes, and mints OAuth tokens through
// `oauthProvider()` rather than `jwt()`'s standalone `/token`).
const DISABLED_AUTH_PATHS = [
  '/token',
  '/request-password-reset',
  '/reset-password',
  '/reset-password/:token',
  '/send-verification-email',
  '/verify-password',
  // The app's own /api/v1/accounts/password and /api/v1/accounts/email routes
  // (with their account-keyed limits) are the only change flows; these core
  // ones would let a session guess the current password around those limits.
  '/change-password',
  '/change-email',
  // No sign-in provider can be unlinked from the app. Left mounted, this would
  // let any fresh session delete the account's own `credential` row (its
  // password) whenever the account holds a second provider row.
  '/unlink-account',
  // Apps register through /api/v1/apps only. These would let any session
  // register a client whose `backchannel_logout_uri` this server then calls at
  // sign-out, with no check of where that name resolves.
  '/oauth2/create-client',
  '/oauth2/update-client',
  '/oauth2/get-client',
  '/oauth2/get-clients',
  '/oauth2/delete-client',
  '/oauth2/client/rotate-secret',
  '/admin/oauth2/create-client',
  '/admin/oauth2/update-client',
  // The app's own /oauth/userinfo is the advertised one. Neither of these asks
  // whether the profile or its account was suspended since the token was
  // issued.
  '/oauth2/userinfo',
  '/oauth2/introspect'
] as const

let hasWarnedMissingAuthClientIp = false

export const resetMissingAuthClientIpWarningForTests = () => {
  hasWarnedMissingAuthClientIp = false
}

// better-auth buffers and parses a body of any size before it looks at who is
// asking. Null when the body is over the cap.
const withBoundedBody = async (request: Request): Promise<Request | null> => {
  if (!request.body) return request
  try {
    const body = await readRequestBodyWithLimit(
      request,
      SMALL_REQUEST_BODY_MAX_BYTES
    )
    return new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: new Uint8Array(body)
    })
  } catch (error) {
    if (isRequestBodyTooLargeError(error)) return null
    throw error
  }
}

const bodyTooLargeResponse = () =>
  new Response(JSON.stringify(ERROR_413), {
    status: 413,
    headers: { 'content-type': 'application/json' }
  })

const withTrustedClientIpHeader = (request: Request): Request => {
  const candidate = getTrustedClientIp(request)
  const verifiedIp = candidate && isValidIP(candidate) ? candidate : undefined

  if (
    !verifiedIp &&
    getTrustProxyIpHeadersConfig() &&
    !hasWarnedMissingAuthClientIp
  ) {
    hasWarnedMissingAuthClientIp = true
    logger.warn({
      message:
        'Auth request arrived without a valid trusted proxy IP header; per-IP auth rate limiting skipped for requests missing an IP'
    })
  }

  if (!verifiedIp && !request.headers.has(TRUSTED_CLIENT_IP_HEADER)) {
    return request
  }

  const headers = new Headers(request.headers)
  if (verifiedIp) {
    headers.set(TRUSTED_CLIENT_IP_HEADER, verifiedIp)
  } else {
    headers.delete(TRUSTED_CLIENT_IP_HEADER)
  }

  const init: RequestInit & { duplex?: 'half' } =
    request.method !== 'GET' && request.method !== 'HEAD' && request.body
      ? { headers, duplex: 'half' }
      : { headers }
  return new Request(request, init)
}

const hasVerifiedClientIp = (request: Request): boolean =>
  request.headers.has(TRUSTED_CLIENT_IP_HEADER)

const ruleWhenClientIpPresent =
  (rule: { window: number; max: number }) => (request: Request) =>
    hasVerifiedClientIp(request) ? rule : false

interface AuthEndpointMetadata {
  path?: string
  options?: {
    metadata?: {
      SERVER_ONLY?: boolean
    }
  }
}

const matchesAuthPathPattern = (pattern: string, path: string): boolean => {
  if (!pattern.includes(':')) return pattern === path
  const patternParts = pattern.split('/')
  const pathParts = path.split('/')
  if (patternParts.length !== pathParts.length) return false
  return patternParts.every((part, index) => {
    const candidate = pathParts[index] ?? ''
    return part.startsWith(':') ? candidate.length > 0 : part === candidate
  })
}

const isDisabledAuthPath = (request: Request): boolean => {
  const path = normalizePathname(request.url, AUTH_BASE_PATH)
  return DISABLED_AUTH_PATHS.some((pattern) =>
    matchesAuthPathPattern(pattern, path)
  )
}

const AUTH_DISCOVERY_PATHS = new Set([
  '/.well-known/openid-configuration',
  '/.well-known/oauth-authorization-server'
])

// better-auth's own discovery documents (`/api/auth/.well-known/...`) keep
// listing the endpoints that DISABLED_AUTH_PATHS turns off. A relying party that
// reads its endpoints from there, such as oauth2-proxy, would call a 404 and fail
// every sign-in, so name the app's own userinfo and leave introspection out.
const advertiseServedEndpoints = async (
  request: Request,
  response: Response,
  baseURL: string
): Promise<Response> => {
  const path = normalizePathname(request.url, AUTH_BASE_PATH)
  if (!AUTH_DISCOVERY_PATHS.has(path)) return response
  if (request.method !== 'GET' || !response.ok) return response

  const metadata = (await response.json()) as Record<string, unknown>
  const served = Object.entries(metadata).filter(
    ([key]) => !key.startsWith('introspection_endpoint')
  )
  return new Response(
    JSON.stringify({
      ...Object.fromEntries(served),
      userinfo_endpoint: `${baseURL}/oauth/userinfo`
    }),
    { status: response.status, headers: response.headers }
  )
}

// A predicate over the exact paths better-auth actually mounts over HTTP (core
// and plugin endpoints, minus `disabledPaths`, server-only ones and
// parameterised patterns such as `/callback/:id`, see the comment above).
const buildKnownEndpointPathMatcher = (
  api: Record<string, unknown>,
  disabledPaths: readonly string[]
): ((path: string) => boolean) => {
  const disabled = new Set(disabledPaths)
  const exact = new Set<string>()
  for (const value of Object.values(api)) {
    const endpoint = value as AuthEndpointMetadata | undefined
    const path = endpoint?.path
    if (
      !path ||
      !endpoint.options ||
      endpoint.options.metadata?.SERVER_ONLY ||
      disabled.has(path) ||
      path.includes(':')
    ) {
      continue
    }
    exact.add(path)
  }
  return (path) => exact.has(path)
}

// Mastodon's `throttle_login_attempts/email`, 25 per hour per normalised
// email, in the `rateLimit` table and independent of any trusted IP. Runs after
// better-auth's own `ip|path` limiter (which answers first when it trips) and
// answers the same way it does: 429, `{ message }` body and `X-Retry-After`.
// Never log the email here.
// Two-factor endpoints that check the session user's current password: they
// share the app's password-change account bucket, so a session cannot guess the
// password here around that route's limit (the plugin's own per-IP rule is off
// without a trusted IP).
const PASSWORD_CHALLENGE_PATHS = new Set([
  '/two-factor/enable',
  '/two-factor/disable',
  '/two-factor/get-totp-uri',
  '/two-factor/generate-backup-codes'
])

const tooManyRequests = (retryAfterSeconds: number) => {
  const retryAfter = String(retryAfterSeconds)
  return new APIError(
    'TOO_MANY_REQUESTS',
    { message: 'Too many requests. Please try again later.' },
    { 'Retry-After': retryAfter, 'X-Retry-After': retryAfter }
  )
}

// A limiter database error fails closed: log it (never the email) and answer
// the 500 better-auth's own limiter would, instead of letting a raw error
// escape as an empty, unlogged response.
const checkRateLimitOrFailClosed = async (
  check: () => Promise<WindowCounterResult>
): Promise<WindowCounterResult> => {
  try {
    return await check()
  } catch (error) {
    logger.error(
      { err: toLoggableError(error) },
      'Failed to check the auth rate limit'
    )
    throw new APIError('INTERNAL_SERVER_ERROR', {
      message: 'Internal Server Error'
    })
  }
}

// What a session that may only pay (`isAccountApprovalPending`) still reaches
// here: reading itself, signing out and signing in, to this or another account.
// The authorize and consent endpoints refuse it themselves
// (`resolveConsentReferenceId`), after better-auth has read their session.
const UNPAID_ACCOUNT_PATHS = [
  /^\/get-session$/,
  /^\/sign-out$/,
  /^\/sign-in\//,
  /^\/two-factor\/(send-otp|verify-(backup-code|otp|totp))$/,
  /^\/passkey\/(generate-authenticate-options|verify-authentication)$/,
  /^\/oauth2\/(authorize|consent)$/
]

// Every endpoint better-auth serves takes a session as it is, so an account
// that has not paid for its plan would change its settings or register an app.
const refuseUnpaidAccount = async (
  ctx: Parameters<typeof getSessionFromCtx>[0] & { path?: string }
) => {
  if (UNPAID_ACCOUNT_PATHS.some((path) => path.test(ctx.path ?? ''))) return
  // Null without a query when the request has no session cookie. The endpoint
  // reuses what this read.
  const session = await getSessionFromCtx(ctx)
  if (!session) return
  const account = await getDatabase()?.getAccountFromId({
    id: session.user.id
  })
  if (account && isAccountApprovalPending(account)) {
    throw new APIError('FORBIDDEN', {
      message: 'This account is not active yet'
    })
  }
}

const beforeAuthEndpointHook = createAuthMiddleware(async (ctx) => {
  await refuseUnpaidAccount(ctx)
  if (PASSWORD_CHALLENGE_PATHS.has(ctx.path)) {
    // The user id is the account id (`account.fields.userId: 'accountId'`), the
    // key the app's own password routes use.
    // A normal lookup (refresh included): the endpoint reuses this session, so
    // it must be the one its own middleware would have read.
    const session = await getSessionFromCtx(ctx)
    if (!session) return
    const result = await checkRateLimitOrFailClosed(() =>
      checkPasswordChangeRateLimit(session.user.id)
    )
    if (!result.allowed) throw tooManyRequests(result.retryAfterSeconds)
    return
  }
  if (ctx.path !== '/sign-in/email') return
  const email = (ctx.body as { email?: unknown } | undefined)?.email
  if (typeof email !== 'string') return
  const result = await checkRateLimitOrFailClosed(() =>
    checkSignInEmailRateLimit(email)
  )
  if (!result.allowed) throw tooManyRequests(result.retryAfterSeconds)
})

// `serviceName` is the visited domain's name (see `resolveAuthServiceName`):
// the passkey relying party name and the 2FA issuer. Both are labels only.
// WebAuthn binds a credential to its rpID (the host, unchanged here), never to
// rpName, and a TOTP secret does not depend on the issuer in its URI, so a
// rename leaves every saved passkey and authenticator working.
const buildAuth = (baseURL: string, serviceName: string) => {
  const config = getConfig()
  const database = getDatabase()
  const db = getKysely()

  const rpID = new URL(baseURL).hostname
  // The env origins are built (and any bad ACTIVITIES_TRUSTED_HOSTS entry
  // warned about) once here; the active Admin › Served domains rows are added per
  // request.
  const trustedOrigins = createTrustedOriginsResolver(
    getBaseURL(),
    config.trustedHosts ?? [],
    getActiveServedDomainNames
  )

  let isKnownEndpointPath: ((path: string) => boolean) | undefined

  const baseAuth = betterAuth({
    logger: {
      level: process.env.NODE_ENV === 'development' ? 'debug' : 'warn'
    },
    // Resolve a session and its account in ONE statement instead of two. Without
    // this better-auth reads the `sessions` row, then reads the `accounts` row
    // it points at, on every authenticated request.
    //
    // The flag lived at `experimental.joins` until better-auth 1.7 moved it
    // here; 1.7 dropped `experimental` entirely, so the old key is silently
    // ignored rather than rejected — which is exactly the shape of a
    // "performance regression nobody notices". `sessionJoins.test.ts` asserts
    // the single statement, so the flag going stale again fails a test.
    //
    // 1.7 also made the flag a request rather than an assertion: the factory now
    // falls back to separate queries for an adapter that leaves `join`
    // unanswered, where 1.6.x read the related rows straight off whatever came
    // back and logged every user out if they were missing. `kyselyAdapter`
    // implements the join contract either way (see the join helpers there).
    advanced: {
      database: {
        joins: true
      },
      ipAddress: {
        ipAddressHeaders: [TRUSTED_CLIENT_IP_HEADER]
      }
    },
    // Database-backed rate limits shared across server processes and restarts.
    // When no trusted client IP can be resolved (`ACTIVITIES_TRUST_PROXY_IP_HEADERS`
    // is unset/false, or a request arrives without a valid IP header), rules
    // return `false` rather than falling back to better-auth's single
    // `no-trusted-ip` / `127.0.0.1` bucket, which would let five failed attempts
    // lock out every user on the instance.
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: AUTH_GLOBAL_RATE_LIMIT.window,
      max: AUTH_GLOBAL_RATE_LIMIT.max,
      customRules: {
        '/sign-in/email': ruleWhenClientIpPresent(AUTH_SIGN_IN_RATE_LIMIT),
        '/two-factor/verify-totp': ruleWhenClientIpPresent(
          AUTH_SIGN_IN_RATE_LIMIT
        ),
        '/two-factor/verify-backup-code': ruleWhenClientIpPresent(
          AUTH_SIGN_IN_RATE_LIMIT
        ),
        '/two-factor/verify-otp': ruleWhenClientIpPresent(
          AUTH_SIGN_IN_RATE_LIMIT
        ),
        '/two-factor/send-otp': ruleWhenClientIpPresent(
          AUTH_SIGN_IN_RATE_LIMIT
        ),
        '/**': (request, currentRule) => {
          if (!hasVerifiedClientIp(request)) return false
          return isKnownEndpointPath?.(
            normalizePathname(request.url, AUTH_BASE_PATH)
          )
            ? currentRule
            : false
        },
        // Static entry so better-auth's `getConfiguredRateLimitWindows` sees the
        // 5-minute window at boot in every process when pruning expired rows.
        '/__max_configured_window__': AUTH_SIGN_IN_RATE_LIMIT
      }
    },
    hooks: {
      before: beforeAuthEndpointHook
    },
    // Better-auth 1.7.4 added experimental OpenTelemetry instrumentation for
    // endpoints, hooks, and database operations, enabled by default. Disable it
    // by default to avoid unexpected tracing spans and overhead unless explicitly
    // enabled via auth configuration.
    experimental: {
      instrumentation: {
        enabled: config.auth?.enableInstrumentation ?? false
      }
    },
    secret: config.secretPhase,
    baseURL,
    // Trust the configured host, any ACTIVITIES_TRUSTED_HOSTS and the active
    // Admin › Served domains rows so a Mastodon client logging into a served
    // alias/custom domain isn't rejected with `403 Invalid origin` on
    // credential sign-in. The union is the same for every per-host instance (it
    // already contains this instance's origin) so a request handled by any
    // instance can sign in from any served domain. A function so better-auth
    // asks per request: a domain turned off drops out of the list as soon as
    // the snapshot does, without rebuilding the cached instances.
    trustedOrigins,
    basePath: AUTH_BASE_PATH,
    // Send failed auth/OAuth requests to our own page instead of better-auth's
    // built-in /api/auth/error, which is a development affordance: in
    // production it does not render at all, it 302s to `/?error=...&
    // error_description=...`, so a Mastodon client presenting a client_id this
    // server no longer knows just lands on the home timeline and its sign-in
    // looks like it silently did nothing.
    //
    // Every authorize-time rejection @better-auth/oauth-provider raises routes
    // through here: invalid_client, client_disabled, unauthorized_client,
    // invalid_redirect, invalid_request, invalid_request_uri,
    // unsupported_response_type, unsupported_prompt_select_account. Core's
    // INVALID_TOKEN can too, but only in the narrow case errorPage.ts describes
    // — its reset endpoint sends both failing branches to the client's
    // callbackURL unless that is empty, and this instance runs its own reset
    // flow regardless. `access_denied` and
    // `invalid_scope` deliberately do not: both are reported to the client's
    // redirect_uri (`formatErrorURL(query.redirect_uri, …)`, with no
    // `getErrorURL` call site for either), per RFC 6749 §4.1.2.1. They are still
    // mapped in errorPage.ts for a client that hands the code back to us.
    //
    // Note this cannot be paired with `onAPIError.onError` for correlation:
    // better-auth's router skips onError for anything it redirects
    // (`if (isAPIError(e) && e.status === 'FOUND') return`), which is exactly
    // this class of failure, and setting onError at all suppresses better-auth's
    // own built-in logging. The error page logs what it renders instead.
    onAPIError: {
      errorURL: AUTH_ERROR_PATH
    },
    database: kyselyAdapter(db, { passkeyRpID: rpID }),
    // Disable unused core credential/mail routes and `jwt()`'s standalone
    // `/api/auth/token` (alongside `disableSettingJwtHeader` below, so session
    // reads cannot mint unscoped JWTs through either path).
    disabledPaths: [...DISABLED_AUTH_PATHS],
    plugins: [
      // Sign the JWKS key (and therefore the OIDC id_tokens the oauthProvider
      // signs via this plugin) with RS256 so the published JWKS matches the
      // `id_token_signing_alg_values_supported: ['RS256']` advertised in the
      // OpenID discovery document. Without this the plugin defaults to
      // EdDSA/Ed25519 and a strict RS256 relying party (e.g. mozilla-django-oidc
      // with OIDC_RP_SIGN_ALGO=RS256) cannot verify the id_token signature.
      //
      // Rollout note: better-auth 1.7 added a per-key `alg` column to `jwks`
      // (and `crv`), so from here on a key records the algorithm it was minted
      // for and the plugin can resolve a signing key by it. Rows written before
      // that migration have a NULL `alg` and still fall back to THIS config.
      // Which means the pre-1.7 hazard stands for them: a deployment that
      // already signed a token with the pre-RS256 default (an Ed25519 key sits
      // in `jwks`) must have that row cleared once on rollout, or the plugin
      // loads the stale Ed25519 key and tries to sign it as RS256, which throws.
      // A fresh deployment generates an RSA key on the first sign / first
      // /api/auth/jwks request and is consistent. Either way this does not
      // affect Mastodon OAuth2 clients: they use opaque access tokens verified
      // against the database (not the JWKS), and id_tokens are short-lived, so
      // no long-lived token depends on the retired EdDSA key.
      jwt({
        // Suppress the /get-session after-hook's automatic JWT signing and
        // set-auth-jwt response header; OAuth tokens come from oauthProvider().
        disableSettingJwtHeader: true,
        jwks: { keyPairConfig: { alg: 'RS256', modulusLength: 2048 } }
      }),
      // rpID/origin are derived from this instance's resolved host so passkey
      // ceremonies run against the domain the request actually arrived on. See
      // `getAuth` and `resolveAuthBaseURL` for how the host is chosen per request.
      passkey({
        rpID,
        rpName: serviceName,
        origin: new URL(baseURL).origin
      }),
      twoFactor({
        issuer: toTotpIssuer(serviceName),
        allowPasswordless: false
      }),
      oauthProvider({
        loginPage: '/auth/signin',
        consentPage: '/oauth/authorize',
        // Derived from the single scope vocabulary so the authorize endpoint
        // accepts exactly the scopes registration validates and metadata
        // advertises. better-auth rejects any requested scope not in this list.
        scopes: [...UsableScopes],
        // The idle window, not a hard lifetime: the bearer guards slide a user
        // token forward when they accept it (at most once a day), because this
        // server issues no refresh tokens. See OAUTH_ACCESS_TOKEN_EXPIRES_IN_SECONDS. App
        // (client_credentials) tokens read `m2mAccessTokenExpiresIn` instead,
        // which stays at better-auth's one-hour default and does not slide.
        accessTokenExpiresIn: OAUTH_ACCESS_TOKEN_EXPIRES_IN_SECONDS,
        codeExpiresIn: 10 * 60,
        // No `refresh_token`: it could never be fulfilled here, so the token
        // endpoint answers `unsupported_grant_type` for it. See OAUTH_GRANT_TYPES.
        grantTypes: [...OAUTH_GRANT_TYPES],
        allowDynamicClientRegistration: false,
        // The client endpoints are off (DISABLED_AUTH_PATHS); this holds for
        // any a later version of the plugin adds.
        clientPrivileges: () => false,
        postLogin: {
          page: '/oauth/authorize',
          // Consent is handled at /oauth/authorize; no additional redirect needed
          shouldRedirect: async () => false,
          consentReferenceId: async ({ session }) =>
            resolveConsentReferenceId({
              database,
              session: session as ConsentSession | undefined
            })
        },
        customAccessTokenClaims: async ({ referenceId }) => {
          return { actorId: referenceId ?? null }
        },
        // better-auth spreads these after its own scope guards, so the email
        // claims must be gated on the GRANTED `email` scope here, the same way
        // /oauth/userinfo gates them — otherwise an openid-only grant (the user
        // unticked email on the consent screen) still receives the address.
        customIdTokenClaims: async ({ user, scopes }) => {
          if (!scopes.includes('email')) return {}
          return {
            email: user?.email ?? null,
            email_verified: user?.emailVerified ?? false
          }
        }
      })
    ],
    emailAndPassword: {
      enabled: config.auth?.enableCredential !== false,
      disableSignUp: true,
      requireEmailVerification: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      password: {
        hash: hashPassword,
        verify: ({ hash, password }: { hash: string; password: string }) =>
          comparePassword(password, hash)
      }
    },
    account: {
      modelName: 'account_providers',
      accountLinking: {
        enabled: true
      },
      fields: {
        userId: 'accountId',
        providerId: 'provider',
        accountId: 'providerId'
      }
    },
    user: {
      modelName: 'accounts',
      fields: {
        email: 'email',
        emailVerified: 'emailVerified',
        name: 'name',
        image: 'image'
      }
    },
    session: {
      storeSessionInDatabase: true,
      modelName: 'sessions',
      fields: {
        userId: 'accountId',
        token: 'token',
        expiresAt: 'expireAt'
      },
      additionalFields: {
        actorId: {
          type: 'string',
          required: false
        }
      }
    },
    pages: {
      signIn: '/auth/signin'
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            if (!database) return
            let account
            try {
              account = await database.getAccountFromId({ id: session.userId })
            } catch (e) {
              logger.error({
                message: 'Failed to load account in session hook',
                error: e
              })
              return false
            }
            if (!account) return false
            // Email-verified, not disabled, and approved or here to pay (see
            // the helper).
            // Every actor suspended is refused too: the session would be
            // minted only for every guarded route to refuse it.
            let actors
            let awaitingPayment: boolean
            try {
              actors = await database.getActorsForAccount({
                accountId: account.id
              })
              awaitingPayment =
                isAccountApprovalPending(account) &&
                (await database.getBillingSubscription({
                  accountId: account.id
                })) !== null
            } catch (e) {
              logger.error({
                message: 'Failed to load account state in session hook',
                error: e
              })
              return false
            }
            if (
              !canCreateSessionForAccount(account, actors, { awaitingPayment })
            ) {
              return false
            }
            return {
              data: {
                ...session,
                // The same rule the web session and OAuth token issuance use:
                // a usable actor (neither deleting nor suspended) wins over a
                // suspended default, so the session is not minted for an
                // identity every guarded route refuses.
                actorId:
                  selectAccountActor(actors, account.defaultActorId)?.id ?? null
              }
            }
          },
          // So the first page after signing in is not counted as signed out.
          after: async (session) => markSessionLive(session.token)
        }
      }
    }
  })

  isKnownEndpointPath = buildKnownEndpointPathMatcher(
    baseAuth.api,
    DISABLED_AUTH_PATHS
  )

  return {
    ...baseAuth,
    // Check `DISABLED_AUTH_PATHS` here as well: better-auth's own `disabledPaths`
    // filter uses `Array.prototype.includes` on the concrete pathname, so a
    // parameterized pattern like `/reset-password/:token` would otherwise slip
    // past `onRequest` and reach the router.
    handler: async (request: Request) => {
      if (isDisabledAuthPath(request)) {
        return new Response('Not Found', { status: 404 })
      }
      const trusted = withTrustedClientIpHeader(request)
      const bounded = await withBoundedBody(trusted)
      if (!bounded) return bodyTooLargeResponse()
      return advertiseServedEndpoints(
        request,
        await baseAuth.handler(bounded),
        baseURL
      )
    }
  }
}

// Cache one better-auth instance per resolved base URL and service name.
// Instances differ only in their passkey rpID/origin and the rpName/issuer
// labels; everything else (database, secret, trusted-origin union, and
// database-backed `rateLimit` counters) is shared across instances and
// processes.
//
// The cache is LRU-bounded: with a concrete ACTIVITIES_TRUSTED_HOSTS list the key
// set is small, but a wildcard entry (e.g. `*.example.com`) lets
// `resolveAuthBaseURL` yield a different concrete subdomain per request — and the
// host is request-influenced — so an unbounded map would be a memory-exhaustion
// vector. A name only comes from the admin settings of a served domain, so it
// adds at most one key per rename. Capping with oldest-entry eviction keeps it
// bounded while still serving every legitimately-used domain.
export const MAX_AUTH_INSTANCES = 32
const authInstances = new Map<string, ReturnType<typeof buildAuth>>()

// The primary's name from the config, for callers that only need session or
// OAuth handling and never show the name.
const configuredServiceName = (): string =>
  getConfig().serviceName || DEFAULT_SERVER_SETTINGS.instance.name

// Get the auth instance for a base URL, defaulting to the configured host and
// its configured name. Pass a per-request base URL (from `resolveAuthBaseURL`)
// and that domain's name (from `resolveAuthServiceName`) for passkey and 2FA
// ceremonies so they use the domain the request arrived on; callers that only
// need session or OAuth handling can omit both.
export const getAuth = (
  baseURL: string = getBaseURL(),
  serviceName: string = configuredServiceName()
) => {
  const key = `${baseURL}\n${serviceName}`
  const cached = authInstances.get(key)
  if (cached) {
    // Refresh recency so the most-used domains survive eviction.
    authInstances.delete(key)
    authInstances.set(key, cached)
    return cached
  }

  if (authInstances.size >= MAX_AUTH_INSTANCES) {
    const oldest = authInstances.keys().next().value
    if (oldest !== undefined) authInstances.delete(oldest)
  }

  const instance = buildAuth(baseURL, serviceName)
  authInstances.set(key, instance)
  return instance
}
