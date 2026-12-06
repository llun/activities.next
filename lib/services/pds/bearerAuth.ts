import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'

import {
  PdsAccountDeactivatedError,
  PdsAccountNotFoundError,
  PdsAccountTakedownError,
  PdsAuthenticationRequiredError,
  PdsError,
  PdsExpiredTokenError,
  PdsInsufficientScopeError,
  PdsInvalidTokenError,
  PdsSessionKeysMissingError
} from './errors'
import { getPdsDomainForRequest } from './host'
import {
  PDS_OAUTH_CHAT_SCOPE,
  PDS_OAUTH_GENERIC_SCOPE,
  hasOAuthScope,
  verifyPdsOAuthResourceRequest
} from './oauth/accessToken'
import { getDpopAccessToken, getDpopNonce } from './oauth/dpop'
import { PdsOAuthDpopNonceError, PdsOAuthError } from './oauth/errors'
import type { PdsSessionStatus } from './principal'
import { verifyPdsAccessToken } from './sessions'
import { xrpcErrorFromThrown, xrpcErrorResponse } from './xrpc'

/** The token of an `Authorization: Bearer <token>` header, or null. */
export const getPdsBearerToken = (req: Request): string | null => {
  const match = req.headers.get('authorization')?.match(/^Bearer +(\S+)$/i)
  return match ? match[1] : null
}

/**
 * The live session behind a request: an app-password `Bearer` token or an
 * atproto OAuth `DPoP` token with its proof. `kind` says which, so a caller
 * never treats an OAuth session id as an app-password one.
 */
export type PdsAccessPrincipal = {
  did: string
  sid: string
  privileged: boolean
  status: PdsSessionStatus
  kind: 'app-password' | 'oauth'
  /** OAuth only: the granted scopes. */
  scope?: string
}

// The public path of an XRPC request, which the DPoP proof's `htu` names:
// the PDS hostname plus this path, never the forwarded request URL.
const requestPath = (req: Request): string =>
  (req as { nextUrl?: { pathname: string } }).nextUrl?.pathname ??
  new URL(req.url).pathname

// A DPoP-path failure, kept apart so its answer carries the DPoP headers.
class PdsDpopAuthError extends Error {
  constructor(
    readonly original: unknown,
    readonly wwwAuthenticateError: string
  ) {
    super('DPoP authentication failed')
  }
}

/** Whether a failure came from the DPoP path, whose answer carries its headers. */
export const isPdsDpopAuthError = (error: unknown): boolean =>
  error instanceof PdsDpopAuthError

const toDpopAuthError = (error: unknown): PdsDpopAuthError => {
  if (error instanceof PdsOAuthDpopNonceError) {
    return new PdsDpopAuthError(
      new PdsError(error.message, 'use_dpop_nonce', 401),
      'use_dpop_nonce'
    )
  }
  if (error instanceof PdsOAuthError) {
    return new PdsDpopAuthError(
      new PdsError(error.message, error.error, 401),
      error.error === 'invalid_dpop_proof'
        ? 'invalid_dpop_proof'
        : 'invalid_token'
    )
  }
  // A resource server answers a bad or expired DPoP token with 401, not the
  // app-password path's 400.
  if (
    error instanceof PdsInvalidTokenError ||
    error instanceof PdsExpiredTokenError
  ) {
    return new PdsDpopAuthError(
      new PdsError(error.message, error.code, 401),
      'invalid_token'
    )
  }
  return new PdsDpopAuthError(error, 'invalid_token')
}

/**
 * The session behind the request's access token, checked live (see
 * `verifyPdsAccessToken` and `verifyPdsOAuthResourceRequest`). Throws
 * `AuthenticationRequired` without a token; `pdsAuthErrorResponse` answers
 * whatever this throws.
 */
export const requirePdsAccessAuth = async (
  database: Database,
  req: Request,
  {
    domain,
    allowInactive = false,
    identityOnly = false
  }: { domain: string; allowInactive?: boolean; identityOnly?: boolean }
): Promise<PdsAccessPrincipal> => {
  if (getDpopAccessToken(req)) {
    let principal: Awaited<ReturnType<typeof verifyPdsOAuthResourceRequest>>
    try {
      principal = await verifyPdsOAuthResourceRequest({
        database,
        req,
        domain,
        path: requestPath(req),
        allowInactive
      })
    } catch (error) {
      throw toDpopAuthError(error)
    }
    if (!principal) throw new PdsAuthenticationRequiredError()
    // An `atproto`-only token is identity-only: it may read its own session
    // (getSession opts out) but nothing else. `transition:generic` is
    // app-password-level access and every other method needs it;
    // `transition:chat.bsky` only adds the privileged chat methods on top.
    if (
      !identityOnly &&
      !hasOAuthScope(principal.scope, PDS_OAUTH_GENERIC_SCOPE)
    ) {
      throw new PdsDpopAuthError(
        new PdsInsufficientScopeError(),
        'insufficient_scope'
      )
    }
    return {
      did: principal.did,
      sid: principal.sessionId,
      privileged:
        hasOAuthScope(principal.scope, PDS_OAUTH_GENERIC_SCOPE) &&
        hasOAuthScope(principal.scope, PDS_OAUTH_CHAT_SCOPE),
      status: principal.status,
      kind: 'oauth',
      scope: principal.scope
    }
  }
  const token = getPdsBearerToken(req)
  if (!token) throw new PdsAuthenticationRequiredError()
  return verifyPdsAccessToken(database, token, { domain, allowInactive })
}

// The account errors the hosted-principal check throws, as apps act on them:
// an account that no longer exists here is a token that no longer works, and
// a blocked or turned-off account is refused with the atproto names the
// official app shows its suspended and deactivated screens for.
const toAppAuthError = (error: unknown): unknown => {
  if (error instanceof PdsAccountNotFoundError) {
    return new PdsInvalidTokenError()
  }
  if (error instanceof PdsAccountTakedownError) {
    return new PdsError('Account has been taken down', 'AccountTakedown', 401)
  }
  if (error instanceof PdsAccountDeactivatedError) {
    return new PdsError(
      'This Bluesky account is turned off or not ready. Check Settings › Other networks on the website.',
      'AccountDeactivated',
      401
    )
  }
  return error
}

const baseAuthErrorResponse = (error: unknown, isHead: boolean): Response => {
  // The one 5xx a session call answers on purpose; its message names no config.
  if (error instanceof PdsSessionKeysMissingError) {
    return xrpcErrorResponse({
      error: error.code,
      message: error.message,
      status: error.statusCode,
      isHead
    })
  }
  return xrpcErrorFromThrown(toAppAuthError(error), isHead)
}

/** The XRPC error answer for an authentication or session failure. */
export const pdsAuthErrorResponse = (
  error: unknown,
  isHead = false
): Response => {
  if (error instanceof PdsDpopAuthError) {
    const response = baseAuthErrorResponse(error.original, isHead)
    const keys = getPdsSessionKeys()
    if (keys) response.headers.set('DPoP-Nonce', getDpopNonce(keys))
    response.headers.set(
      'WWW-Authenticate',
      `DPoP error="${error.wwwAuthenticateError}"`
    )
    return response
  }
  return baseAuthErrorResponse(error, isHead)
}

/**
 * Sets a fresh `DPoP-Nonce` on an XRPC answer to an `Authorization: DPoP`
 * request on a PDS hostname with OAuth on, so the client's cached nonce never
 * goes stale and its next call (a streamed uploadBlob, which cannot be
 * retried) needs no 401 round trip. The route calls this on every answer.
 */
export const withPdsDpopNonce = (
  response: Response,
  req: Request
): Response => {
  if (!getDpopAccessToken(req)) return response
  const keys = getPdsSessionKeys()
  // The config flag only: a database read here could fail an answer whose
  // write already happened. A domain whose sign-in switch is off refuses the
  // token anyway, and a nonce alone grants nothing.
  const pdsDomain = getPdsDomainForRequest(req.headers)
  if (!keys || !pdsDomain?.enabled || !pdsDomain.oauth) return response
  response.headers.set('DPoP-Nonce', getDpopNonce(keys))
  return response
}
