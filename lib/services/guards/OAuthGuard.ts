import { verifyBearerToken } from 'better-auth/oauth2'
import crypto from 'crypto'
import { NextRequest } from 'next/server'

import { getBaseURL } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import {
  OAUTH_ACCESS_TOKEN_EXPIRES_IN_SECONDS,
  OAUTH_ACCESS_TOKEN_SLIDE_INTERVAL_SECONDS
} from '@/lib/services/auth/constants'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { refuseReadOnlyWrite } from '@/lib/services/billing/readOnlyWrites'
import { isEmailAllowedForAccount } from '@/lib/services/domains/signUpDomain'
import { oauthLogger } from '@/lib/services/oauth/logging'
import { Scope } from '@/lib/types/database/operations'
import { Actor } from '@/lib/types/domain/actor'
import { Client } from '@/lib/types/oauth2/client'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  HTTP_STATUS,
  StatusCode,
  apiErrorResponse,
  apiResponse,
  codeMap
} from '@/lib/utils/response'
import { selectAccountActor } from '@/lib/utils/selectAccountActor'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  isActorApprovalPending,
  isActorConfirmationPending,
  isActorModerationBlocked
} from './accountState'
import {
  annotateAuthAnonymous,
  annotateAuthRejection,
  annotateAuthSuccess
} from './authTrace'
import { hasSameOriginProof } from './sameOriginProof'
import { hasGrantedScope } from './scopeHierarchy'
import {
  AppRouterParams,
  AuthenticatedApiHandle,
  AuthenticatedAppApiHandle,
  OptionalAuthenticatedApiHandle
} from './types'

// better-auth stores tokens as SHA-256 base64url (matching its defaultHasher)
export const hashToken = (token: string): string => {
  const hash = crypto.createHash('sha256').update(token).digest()
  return hash
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

// JWTs have three dot-separated base64url segments (header.payload.signature)
const isJwtFormat = (token: string): boolean => {
  const parts = token.split('.')
  return parts.length === 3 && parts.every((p) => p.length > 0)
}

const parseStoredScopes = (raw: string): string[] => {
  if (raw.startsWith('[')) {
    try {
      return JSON.parse(raw) as string[]
    } catch {
      return []
    }
  }
  return raw.split(' ')
}

const hasRequiredScopes = ({
  grantedScopes,
  scopes,
  matchMode
}: {
  grantedScopes: string[]
  scopes: Scope[]
  matchMode: ScopeMatchMode
}) => {
  if (scopes.length === 0) return false

  if (matchMode === 'all') {
    return scopes.every((scope) => hasGrantedScope(grantedScopes, scope))
  }
  return scopes.some((scope) => hasGrantedScope(grantedScopes, scope))
}

export const getTokenFromHeader = (
  authorizationHeader: string | null
): string | null => {
  if (!authorizationHeader) return null
  const parts = authorizationHeader.trim().split(/\s+/)
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null
  return parts[1] || null
}

export const isBearerAuthorizationHeader = (
  authorizationHeader: string | null
): boolean =>
  authorizationHeader?.trim().split(/\s+/, 1)[0]?.toLowerCase() === 'bearer'

export {
  isAccountConfirmationPending,
  isActorConfirmationPending,
  isActorModerationBlocked
} from './accountState'

type ScopeMatchMode = 'all' | 'any'

// Every failed bearer check answers with the same bare 401, which makes an
// authentication failure impossible to tell apart in production: an expired
// token, a revoked one, a scope mismatch and a grant with no actor all look
// identical. Record which check fired — never the token — so raising
// `LOG_LEVEL` to debug is enough to diagnose one.
const rejectBearer = (
  reason: string,
  statusCode: StatusCode,
  extra: Record<string, string | number | boolean | string[] | undefined> = {}
) => {
  annotateAuthRejection(reason, {
    auth_type: 'bearer',
    status: statusCode,
    ...extra
  })
  oauthLogger.debug(
    { endpoint: 'guard', reason, status: statusCode, ...extra },
    `Bearer token rejected with ${statusCode}`
  )
  return apiErrorResponse(statusCode)
}

type GuardDatabase = NonNullable<ReturnType<typeof getDatabase>>

type GuardContext<P> = {
  currentActor: Actor
  database: GuardDatabase
  params: Promise<P>
  grantedScopes?: string[]
  // The OAuth client id behind a bearer token, when the request authenticated
  // via a token (not the web session). Lets handlers resolve the owning client
  // (e.g. to record the Mastodon "application" on a created status).
  clientId?: string | null
}

// Token-level context resolved before any actor is required. App
// (client_credentials) tokens have no actor, so actorId may be null here.
type TokenAuthContext = {
  grantedScopes: string[]
  actorId: string | null
  clientId: string | null
  // The account the token was issued for. App (client_credentials) tokens have
  // none; a user token always does, even when the grant recorded no actor.
  userId: string | null
  // What `extendAccessTokenIfDue` needs, for a token that may slide: a user's
  // opaque token. Null for app tokens and JWTs. The guards apply it only once
  // they have accepted the request.
  slide: TokenSlide | null
}

type TokenSlide = {
  hashedToken: string
  storedExpiresAt: Date
}

// A token acts only as a local profile of the account it was issued to: never
// an account-owned Bluesky actor (which carries its owner's accountId but is
// not a profile here), never the headless signer, never another account's
// actor. A token with no user (none is issued for an actor that way) is not
// held to the ownership half.
const isTokenActor = (actor: Actor | null, userId: string | null) =>
  isLocalAccountActor(actor) && (!userId || actor.account.id === userId)

// The actor an account acts as when a token carries no actor reference of its
// own. Only reached on that fallback path, so the two extra reads stay off the
// hot auth path.
const resolveAccountActorId = async (
  database: GuardDatabase,
  accountId: string | null
): Promise<string | null> => {
  if (!accountId) return null

  const [account, actors] = await Promise.all([
    database.getAccountFromId({ id: accountId }),
    database.getActorsForAccount({ accountId })
  ])
  return selectAccountActor(actors, account?.defaultActorId)?.id ?? null
}

// Slides a user's opaque access token forward while its client keeps using it,
// so the token lapses a full OAUTH_ACCESS_TOKEN_EXPIRES_IN_SECONDS after its
// last slide — up to one slide interval less after its last accepted request,
// since a request inside the interval does not write. This server cannot issue
// refresh tokens (`offline_access` is not in its scope vocabulary), so without
// the slide every client was signed out on the seventh day after authorizing,
// however active it was. An earlier sliding session on the pre-better-auth
// `tokens` table did this; the move to `oauthAccessToken` dropped it.
//
// Every guard calls this only after it has accepted the request — past the
// expiry, scope, actor, moderation and confirmation checks — so a suspended
// account's client polling into 403s does not keep its token alive.
//
// Writes only once the token has been in use for a slide interval since it was
// issued or last extended, so a busy client costs one UPDATE a day. A failed
// write is not fatal and not lost: the request is already authenticated, and
// the row is still due, so the client's next request tries again.
const extendAccessTokenIfDue = async (
  database: GuardDatabase,
  slide: TokenSlide | null
): Promise<void> => {
  if (!slide) return

  const expiresAt = Date.now() + OAUTH_ACCESS_TOKEN_EXPIRES_IN_SECONDS * 1000
  if (
    expiresAt - slide.storedExpiresAt.getTime() <
    OAUTH_ACCESS_TOKEN_SLIDE_INTERVAL_SECONDS * 1000
  ) {
    return
  }

  try {
    await database.extendOAuthAccessToken({
      hashedToken: slide.hashedToken,
      expiresAt
    })
  } catch (e) {
    logger.warn({
      message: 'Failed to extend OAuth access token expiry',
      err: toLoggableError(e)
    })
  }
}

// Validates a bearer token (JWT or opaque): jwks verification, DB existence
// (revocation), expiry, and scope checks — but does NOT require or resolve an
// actor. Callers add the actor-resolution step on top. Precondition: the
// caller has already confirmed an `Authorization: Bearer …` header is present.
const resolveTokenContext = async ({
  req,
  scopes,
  matchMode
}: {
  req: NextRequest
  scopes: Scope[]
  matchMode: ScopeMatchMode
}): Promise<
  | { valid: true; context: TokenAuthContext; database: GuardDatabase }
  | { valid: false; response: Response }
> => {
  const database = getDatabase()
  if (!database) {
    return { valid: false, response: apiErrorResponse(500) }
  }

  const token = getTokenFromHeader(req.headers.get('Authorization'))
  if (!token) {
    return {
      valid: false,
      response: rejectBearer('malformed_authorization_header', 401)
    }
  }

  const baseURL = getBaseURL()
  const jwksUrl = `${baseURL}/api/auth/jwks`

  // Distinguish JWT from opaque tokens by format: JWTs have three
  // dot-separated segments. This prevents tampered/expired JWTs from
  // falling through to the opaque DB lookup path.
  let jwtPayload: Record<string, unknown> | null = null
  let slide: TokenSlide | null = null
  let grantedScopes: string[] = []

  try {
    if (isJwtFormat(token)) {
      try {
        // Scope hierarchy (for example read satisfying read:statuses) is
        // handled below so JWT and opaque tokens behave the same way, so no
        // `requiredScopes` are passed here. `verifyBearerToken` is better-auth
        // 1.7's successor to `verifyAccessToken`; it additionally rejects
        // DPoP-bound tokens presented as plain bearer tokens, which this
        // resource server has no way to sender-constrain. (`verifyJwsAccessToken`,
        // which the compiler suggests on the rename, is NOT the equivalent — it
        // takes `jwksFetch` rather than `jwksUrl` and skips that check.)
        jwtPayload = (await verifyBearerToken(token, {
          jwksUrl,
          verifyOptions: {
            issuer: baseURL,
            audience: baseURL
          }
        })) as Record<string, unknown>
      } catch {
        // JWT verification failed (expired, invalid signature, wrong scope,
        // etc.) — reject immediately, do NOT fall through to opaque lookup
        return {
          valid: false,
          response: rejectBearer('jwt_verification_failed', 401)
        }
      }

      const jwtScope = jwtPayload.scope as string | undefined
      const jwtScopes = jwtScope ? jwtScope.split(' ') : []
      grantedScopes = jwtScopes

      if (!hasRequiredScopes({ grantedScopes: jwtScopes, scopes, matchMode })) {
        return {
          valid: false,
          response: rejectBearer('insufficient_scope', 401, {
            required_scopes: scopes,
            granted_scopes: jwtScopes
          })
        }
      }
    }

    // Verify the token exists in DB (revocation check for JWTs,
    // primary auth check for opaque tokens).
    // better-auth's storeToken() hashes ALL token types (JWT and opaque)
    // via defaultHasher (SHA-256 base64url) before storing in the
    // oauthAccessToken.token column.
    // See: @better-auth/oauth-provider/dist/utils-DgozotLg.mjs storeToken()
    const hashedToken = hashToken(token)
    const storedToken = await database.getOAuthAccessTokenByHash({
      hashedToken
    })
    if (!storedToken) {
      return { valid: false, response: rejectBearer('token_not_found', 401) }
    }

    // For opaque tokens, check expiration and scopes manually
    // (JWT verification already handles these for JWT tokens)
    if (!jwtPayload) {
      // Epoch milliseconds on both backends: the query normalises a SQLite
      // `YYYY-MM-DD HH:MM:SS` value as UTC rather than local time, the way
      // `kyselyAdapter` reads it for better-auth.
      const storedExpiresAt = new Date(storedToken.expiresAt)
      if (storedExpiresAt < new Date()) {
        return { valid: false, response: rejectBearer('token_expired', 401) }
      }
      // Fall back to an empty scope string if the column is null/undefined so
      // parseStoredScopes can't throw — a scopeless token then fails the scope
      // check with 401 rather than surfacing a 500.
      const storedScopes = parseStoredScopes(storedToken.scopes ?? '')
      grantedScopes = storedScopes

      if (
        !hasRequiredScopes({ grantedScopes: storedScopes, scopes, matchMode })
      ) {
        return {
          valid: false,
          response: rejectBearer('insufficient_scope', 401, {
            required_scopes: scopes,
            granted_scopes: storedScopes
          })
        }
      }

      // Only a user's token slides. An app (client_credentials) token has no
      // user and keeps its one-hour lifetime; a JWT's `exp` is signed into the
      // token and cannot be moved, which is why this sits on the opaque branch.
      if (storedToken.userId) {
        slide = { hashedToken, storedExpiresAt }
      }
    }

    // Extract actorId: from JWT claims or from stored referenceId (opaque).
    // App (client_credentials) tokens have no actor — the JWT actorId claim is
    // absent (undefined) and the opaque referenceId is null/empty — so
    // normalize both to null to honor the string | null context type.
    const actorId = jwtPayload
      ? (jwtPayload.actorId as string | null | undefined) || null
      : storedToken.referenceId || null

    // storedToken is always fetched above (revocation check) for both JWT and
    // opaque tokens, so clientId is available without an extra query.
    const clientId = storedToken.clientId || null

    return {
      valid: true,
      context: {
        grantedScopes,
        actorId,
        clientId,
        userId: storedToken.userId || null,
        slide
      },
      database
    }
  } catch (e) {
    logger.error(e as Error)
    return { valid: false, response: apiErrorResponse(500) }
  }
}

// Endpoints that must still reach an account awaiting confirmation AS ITSELF
// opt in with `unconfirmedAccount: 'allow'`. There is exactly one — resending its
// own confirmation e-mail — and Mastodon carves out the same endpoint
// (`Api::V1::Emails::ConfirmationsController` never calls `require_user!`).
// Blocking it everywhere would make the pending state unrecoverable for a
// client that lost the e-mail. It relaxes the confirmation test and NOTHING
// else: a suspended actor or a disabled account is still refused, because
// `isActorModerationBlocked` runs regardless.
//
// What an endpoint does with an account that has not confirmed its address:
// - `reject` (the default, and what every mandatory guard wants): 403.
// - `allow`: reaches the handler as itself (for the confirmation-resend endpoint).
// - `anonymous`: drops the actor and lets the request continue as if no token
//   had been sent, which is what `OptionalOAuthGuard` needs: refusing there made
//   presenting a valid token FAIL a public read that succeeds with no
//   Authorization header at all.
//
// An account that has not paid for its plan yet (`isActorApprovalPending`) gets
// the same three answers: it usually has to confirm its address first, so the
// resend endpoint has to reach it too. A cookie session never gets here with
// one, because `getActorFromSession` resolves no actor for it.
export type UnconfirmedAccountDisposition = 'reject' | 'allow' | 'anonymous'

export type AccountStateOptions = {
  unconfirmedAccount?: UnconfirmedAccountDisposition
}

// Why an account may not act yet, or null when it may.
const getPendingReason = (actor: Actor) =>
  isActorConfirmationPending(actor)
    ? 'account_unconfirmed'
    : isActorApprovalPending(actor)
      ? 'account_unapproved'
      : null

const resolveAuthenticatedContext = async <P>({
  req,
  context,
  scopes,
  matchMode,
  unconfirmedAccount = 'reject'
}: {
  req: NextRequest
  context: AppRouterParams<P>
  scopes: Scope[]
  matchMode: ScopeMatchMode
} & AccountStateOptions): Promise<
  | { authenticated: true; context: GuardContext<P> }
  | { authenticated: false; response?: Response }
> => {
  const database = getDatabase()
  if (!database) {
    return { authenticated: false, response: apiErrorResponse(500) }
  }

  const authorizationToken = req.headers.get('Authorization')
  if (isBearerAuthorizationHeader(authorizationToken)) {
    const tokenResult = await resolveTokenContext({ req, scopes, matchMode })
    if (!tokenResult.valid) {
      return { authenticated: false, response: tokenResult.response }
    }

    const { actorId, clientId, grantedScopes, userId, slide } =
      tokenResult.context

    try {
      // A grant that resolved no actor reference (see
      // `resolveConsentReferenceId`) leaves the token with no actorId, which
      // would 401 every bearer route it is presented to until the client
      // re-authorizes. Resolve the account's actor the same way the browser
      // session does so an already-issued token recovers on its own. App
      // (client_credentials) tokens carry no user and stay actor-less.
      const resolvedActorId =
        actorId ?? (await resolveAccountActorId(database, userId))
      if (!resolvedActorId) {
        return {
          authenticated: false,
          response: rejectBearer('no_actor_for_token', 401)
        }
      }

      const actor = await database.getActorFromId({ id: resolvedActorId })
      if (!actor) {
        return {
          authenticated: false,
          response: rejectBearer('actor_not_found', 401)
        }
      }
      if (!isTokenActor(actor, userId)) {
        return {
          authenticated: false,
          response: rejectBearer('actor_not_token_profile', 401)
        }
      }
      const parsedActor = Actor.parse(actor)
      if (isActorModerationBlocked(parsedActor)) {
        return {
          authenticated: false,
          response: rejectBearer('actor_moderation_blocked', 403, {
            actor_id: parsedActor.id
          })
        }
      }
      const pendingReason = getPendingReason(parsedActor)
      if (pendingReason) {
        // No `response` on the anonymous disposition: that is the same shape a
        // missing session returns, which is exactly what makes the caller fall
        // through to its unauthenticated path.
        if (unconfirmedAccount === 'anonymous') {
          return { authenticated: false }
        }
        if (unconfirmedAccount === 'reject') {
          return {
            authenticated: false,
            response: rejectBearer(pendingReason, 403, {
              actor_id: parsedActor.id
            })
          }
        }
      }

      // The allowed emails decide who may sign in; a token issued before an
      // address was taken off them stops with the web session
      // (`getAccountFromSession`). One still to confirm its address may change
      // it to an allowed one.
      const { account } = parsedActor
      if (
        !pendingReason &&
        account &&
        !(await isEmailAllowedForAccount(database, account.email, account.id))
      ) {
        if (unconfirmedAccount === 'anonymous') return { authenticated: false }
        return {
          authenticated: false,
          response: rejectBearer('email_not_allowed', 403, {
            actor_id: parsedActor.id
          })
        }
      }

      await extendAccessTokenIfDue(database, slide)

      annotateAuthSuccess({
        authType: 'bearer',
        actorId: parsedActor.id,
        clientId,
        userId,
        grantedScopes
      })

      return {
        authenticated: true,
        context: {
          currentActor: parsedActor,
          database,
          params: context.params,
          grantedScopes,
          clientId
        }
      }
    } catch (e) {
      logger.error(e as Error)
      return { authenticated: false, response: apiErrorResponse(500) }
    }
  }

  const session = await getServerAuthSession()
  if (!session?.user?.email) {
    return { authenticated: false }
  }

  if (!hasSameOriginProof(req)) {
    annotateAuthRejection('csrf_failed', {
      auth_type: 'session',
      status: 403
    })
    return { authenticated: false, response: apiErrorResponse(403) }
  }

  const currentActor = await getActorFromSession(database, session)
  if (!currentActor) {
    annotateAuthRejection('session_actor_not_found', {
      auth_type: 'session',
      status: 401
    })
    return { authenticated: false, response: apiErrorResponse(401) }
  }
  if (isActorModerationBlocked(currentActor)) {
    annotateAuthRejection('actor_moderation_blocked', {
      auth_type: 'session',
      status: 403,
      actor_id: currentActor.id
    })
    return { authenticated: false, response: apiErrorResponse(403) }
  }
  if (isActorConfirmationPending(currentActor)) {
    annotateAuthRejection('account_unconfirmed', {
      auth_type: 'session',
      status: 403,
      actor_id: currentActor.id
    })
    if (unconfirmedAccount === 'anonymous') {
      return { authenticated: false }
    }
    if (unconfirmedAccount === 'reject') {
      return { authenticated: false, response: apiErrorResponse(403) }
    }
  }

  annotateAuthSuccess({
    authType: 'session',
    actorId: currentActor.id
  })

  return {
    authenticated: true,
    context: { currentActor, database, params: context.params }
  }
}

const createOAuthGuard =
  (matchMode: ScopeMatchMode) =>
  <P>(
    scopes: Scope[],
    handle: AuthenticatedApiHandle<P>,
    options: {
      errorResponse?: (req: NextRequest, statusCode: StatusCode) => Response
    } & AccountStateOptions = {}
  ) =>
  async (req: NextRequest, context: AppRouterParams<P>) => {
    const result = await resolveAuthenticatedContext({
      req,
      context,
      scopes,
      matchMode,
      unconfirmedAccount: options.unconfirmedAccount
    })
    if (!result.authenticated) {
      if (!result.response) {
        annotateAuthRejection('missing_credentials', {
          status: 401,
          required_scopes: scopes
        })
      }
      const response = result.response ?? apiErrorResponse(401)
      // Let CORS-enabled routes attach their allowed-method CORS headers to the
      // guard's 401/403/500 responses so cross-origin clients can read the
      // error instead of seeing an opaque browser CORS failure.
      return options.errorResponse
        ? options.errorResponse(req, response.status as StatusCode)
        : response
    }

    const { database, currentActor } = result.context
    return (
      (await refuseReadOnlyWrite(req, database, currentActor)) ??
      handle(req, result.context)
    )
  }

/**
 * Requires ALL specified scopes to be present on the token.
 */
export const OAuthGuard = createOAuthGuard('all')

/**
 * Requires at least ONE of the specified scopes to be present on the token.
 */
export const OAuthGuardAnyScope = createOAuthGuard('any')

/**
 * Bearer-only guard for app-level (client_credentials) endpoints. Validates the
 * token + scopes like OAuthGuard, but does NOT fall back to the cookie session
 * and does NOT require an actor: it resolves the actor only when the token
 * carries one, and always surfaces the owning client. Use for Mastodon
 * endpoints (e.g. apps/verify_credentials) that must accept app tokens with no
 * associated user/actor.
 */
export const OAuthAppGuard =
  <P>(
    scopes: Scope[],
    handle: AuthenticatedAppApiHandle<P>,
    options: {
      errorResponse?: (req: NextRequest, statusCode: StatusCode) => Response
      matchMode?: ScopeMatchMode
    } & AccountStateOptions = {}
  ) =>
  async (req: NextRequest, context: AppRouterParams<P>) => {
    const fail = (response: Response) =>
      options.errorResponse
        ? options.errorResponse(req, response.status as StatusCode)
        : response

    const authorizationToken = req.headers.get('Authorization')
    if (!isBearerAuthorizationHeader(authorizationToken)) {
      annotateAuthRejection('missing_authorization_header', {
        auth_type: 'bearer',
        status: 401
      })
      return fail(apiErrorResponse(401))
    }

    const tokenResult = await resolveTokenContext({
      req,
      scopes,
      matchMode: options.matchMode ?? 'all'
    })
    if (!tokenResult.valid) {
      return fail(tokenResult.response)
    }

    const { database } = tokenResult
    const { actorId, clientId, grantedScopes, userId, slide } =
      tokenResult.context

    let currentActor: Actor | null = null
    let client: Client | null = null
    try {
      // A token that delegates an actor must resolve to a live actor. If the
      // actor was deleted, fail safe with 401 rather than silently downgrading
      // to an actor-less (app-level) context. A user token whose grant recorded
      // no actor reference recovers through the account, matching the
      // user-facing guard. Genuine app (client_credentials) tokens have neither
      // an actor nor a user and skip this entirely.
      const resolvedActorId =
        actorId ?? (await resolveAccountActorId(database, userId))
      if (resolvedActorId) {
        const actor = await database.getActorFromId({ id: resolvedActorId })
        if (!actor) {
          return fail(rejectBearer('actor_not_found', 401))
        }
        if (!isTokenActor(actor, userId)) {
          return fail(rejectBearer('actor_not_token_profile', 401))
        }
        currentActor = Actor.parse(actor)
        if (isActorModerationBlocked(currentActor)) {
          return fail(rejectBearer('actor_moderation_blocked', 403))
        }
        const pendingReason = getPendingReason(currentActor)
        if (options.unconfirmedAccount !== 'allow' && pendingReason) {
          return fail(rejectBearer(pendingReason, 403))
        }
        const { account } = currentActor
        if (
          !pendingReason &&
          account &&
          !(await isEmailAllowedForAccount(database, account.email, account.id))
        ) {
          return fail(rejectBearer('email_not_allowed', 403))
        }
      }

      // Resolve the owning client by id (an indexed primary-key lookup) rather
      // than re-hashing the token and joining oauthAccessToken again. Re-parse
      // at the guard boundary for the same defensive validation applied to
      // currentActor above.
      if (clientId) {
        const clientRow = await database.getClientFromId({ clientId })
        client = clientRow ? Client.parse(clientRow) : null
      }
    } catch (e) {
      // Mirror resolveAuthenticatedContext: a DB error during actor/client
      // resolution returns a clean 500 instead of an unhandled rejection.
      logger.error(e as Error)
      return fail(apiErrorResponse(500))
    }

    await extendAccessTokenIfDue(database, slide)

    annotateAuthSuccess({
      authType: 'bearer',
      actorId: currentActor?.id ?? null,
      clientId: client?.id ?? clientId,
      userId,
      grantedScopes
    })

    return handle(req, {
      currentActor,
      client,
      grantedScopes,
      database,
      params: context.params,
      // See `AuthenticatedAppApiHandle`'s `userId` field for why this, and not
      // `currentActor`, is what tells an app token from a user token.
      userId
    })
  }

export const corsErrorResponse =
  (allowedMethods: HttpMethod[]) =>
  (req: NextRequest, responseStatusCode: StatusCode) =>
    apiResponse({
      req,
      allowedMethods,
      data: codeMap[responseStatusCode],
      responseStatusCode
    })

export const OptionalOAuthGuard =
  <P>(
    scopes: Scope[],
    handle: OptionalAuthenticatedApiHandle<P>,
    options: {
      errorResponse?: (req: NextRequest, statusCode: StatusCode) => Response
      matchMode?: ScopeMatchMode
    } = {}
  ) =>
  async (req: NextRequest, context: AppRouterParams<P>) => {
    const result = await resolveAuthenticatedContext({
      req,
      context,
      scopes,
      matchMode: options.matchMode ?? 'all',
      // Served WITHOUT its identity — neither refused nor accepted as itself.
      // Both alternatives are wrong here and the full argument lives in
      // docs/architecture.md's "An Unconfirmed Account May Not Act"; the short of it is
      // that refusing made a valid token fail a read that succeeds with no
      // token, and accepting hands an unverified account real capability.
      unconfirmedAccount: 'anonymous'
    })

    if (result.authenticated) {
      return handle(req, result.context)
    }

    if (result.response) {
      // Refuse moderation-blocked (suspended) actors with 403, and propagate server errors (500).
      if (result.response.status === 403 || result.response.status >= 500) {
        return options.errorResponse
          ? options.errorResponse(req, result.response.status as StatusCode)
          : result.response
      }
      // For 401 (invalid/expired/unrecognized token or no session actor),
      // downgrade to anonymous rather than failing a public read that
      // succeeds with no Authorization header at all (matching Mastodon's
      // authorize_if_got_token! behavior).
      annotateAuthAnonymous({ downgraded: true })
    } else {
      annotateAuthAnonymous({ downgraded: false })
    }

    const database = getDatabase()
    if (!database) {
      return options.errorResponse
        ? options.errorResponse(req, HTTP_STATUS.INTERNAL_SERVER_ERROR)
        : apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }

    return handle(req, {
      currentActor: null,
      database,
      params: context.params
    })
  }
