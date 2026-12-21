import crypto from 'node:crypto'

import type { PdsSessionKeys } from '@/lib/config/blueskyPds'
import {
  getPdsSessionKeys,
  isPdsSpacesAllowedOnDomain
} from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'
import { PdsError } from '@/lib/services/pds/errors'
import { getHostedSessionPrincipal } from '@/lib/services/pds/principal'
import { getPdsAudience } from '@/lib/services/pds/sessions'
import { logger } from '@/lib/utils/logger'

import {
  PDS_OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  signOAuthAccessToken
} from './accessToken'
import {
  type PdsOAuthClientAuthentication,
  authenticatePdsOAuthClient,
  sameClientAuthentication
} from './clientAuth'
import { type PdsOAuthClient, resolvePdsOAuthClient } from './clientMetadata'
import { verifyDpopProof } from './dpop'
import {
  PdsOAuthError,
  invalidDpopProofError,
  invalidGrantError
} from './errors'
import {
  PDS_OAUTH_MAX_GRANTED_SCOPE_LENGTH,
  getPdsOAuthGrantedScope,
  resolvePdsOAuthTokenScope,
  withoutPdsSpacePermissions
} from './scopes'

// The reference provider's lifetimes: a public client's session lasts at most
// two weeks from sign-in (its refresh token until then); a confidential
// client's session two years, each refresh token three months from its issue.
const PUBLIC_SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000
const CONFIDENTIAL_SESSION_TTL_MS = 2 * 365 * 24 * 60 * 60 * 1000
const CONFIDENTIAL_REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000

export type PdsOAuthTokenResult = {
  access_token: string
  token_type: 'DPoP'
  expires_in: number
  refresh_token: string
  scope: string
  sub: string
}

/** The SHA-256 of a code or refresh token, base64url; only this is stored. */
export const hashOAuthToken = (value: string): string =>
  crypto.createHash('sha256').update(value).digest('base64url')

// A code or refresh token is `<id>.<secret>`; the id never contains a dot.
export const splitOAuthToken = (
  value: string
): { id: string; secret: string } | null => {
  const index = value.indexOf('.')
  if (index <= 0 || index === value.length - 1) return null
  return { id: value.slice(0, index), secret: value.slice(index + 1) }
}

const requireAudience = (domain: string): string => {
  const aud = getPdsAudience(domain)
  if (!aud)
    throw new PdsOAuthError('invalid_request', 'OAuth is not configured')
  return aud
}

// The account must still be able to act on this PDS right now: turned off,
// moved out, deleted or moderated ends the grant, as it ends an app session.
// Only an account answer is invalid_grant: anything else (a database blip) is
// rethrown as a server_error, or the client would drop a good session.
const requireActiveAccount = async (
  database: Database,
  { did, domain }: { did: string; domain: string }
): Promise<void> => {
  let status: string
  try {
    status = (await getHostedSessionPrincipal(database, { did, domain })).status
  } catch (error) {
    if (error instanceof PdsError) {
      throw invalidGrantError('Account may not sign in')
    }
    throw error
  }
  if (status !== 'active') throw invalidGrantError('Account may not sign in')
}

// The scope a token carries for `did`: `space:` permissions only while the
// domain serves Spaces to this account, with `authority=self` resolved.
const tokenScopeFor = (scope: string, did: string, domain: string): string =>
  resolvePdsOAuthTokenScope(scope, {
    did,
    spaces: isPdsSpacesAllowedOnDomain(domain, did)
  })

const sessionLifetimes = (
  clientAuth: PdsOAuthClientAuthentication,
  now: number
): { expiresAt: number; refreshExpiresAt: number } => {
  const confidential = clientAuth.method === 'private_key_jwt'
  const expiresAt =
    now + (confidential ? CONFIDENTIAL_SESSION_TTL_MS : PUBLIC_SESSION_TTL_MS)
  const refreshExpiresAt = confidential
    ? Math.min(now + CONFIDENTIAL_REFRESH_TTL_MS, expiresAt)
    : expiresAt
  return { expiresAt, refreshExpiresAt }
}

const exchangeAuthorizationCode = async ({
  database,
  domain,
  issuer,
  client,
  clientAuth,
  jkt,
  params,
  keys,
  now
}: {
  database: Database
  domain: string
  issuer: string
  client: PdsOAuthClient
  clientAuth: PdsOAuthClientAuthentication
  jkt: string
  params: URLSearchParams
  keys: PdsSessionKeys
  now: number
}): Promise<PdsOAuthTokenResult> => {
  const code = params.get('code')
  if (!code) throw invalidGrantError('code is required')
  const redirectUri = params.get('redirect_uri')
  if (!redirectUri) throw invalidGrantError('redirect_uri is required')
  const codeVerifier = params.get('code_verifier')
  if (!codeVerifier) throw invalidGrantError('code_verifier is required')
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(codeVerifier)) {
    throw invalidGrantError('Invalid code_verifier')
  }

  const parsed = splitOAuthToken(code)
  if (!parsed) throw invalidGrantError('Invalid authorization code')
  const codeHash = hashOAuthToken(code)
  const request = await database.claimPdsOAuthRequest({
    id: parsed.id,
    codeHash,
    clientId: client.clientId,
    domain,
    now
  })
  if (!request) {
    // The request row is gone: either the code was never valid or it was
    // already exchanged. A live session with its id means the latter, so the
    // reuse ends that session, but only when it is this client's, on this
    // domain, bound to this DPoP key.
    const session = await database.getPdsOAuthSession({ id: parsed.id })
    if (
      session &&
      session.domain === domain &&
      session.clientId === client.clientId &&
      session.dpopJkt === jkt
    ) {
      await database.deletePdsOAuthSession({ id: session.id })
    }
    throw invalidGrantError('Authorization code is invalid or already used')
  }
  if (!request.did) {
    throw invalidGrantError('Authorization code was not consented')
  }
  await requireActiveAccount(database, { did: request.did, domain })
  if (!sameClientAuthentication(request.clientAuth, clientAuth)) {
    throw invalidGrantError('Client authentication does not match the request')
  }
  if (request.dpopJkt !== jkt) {
    throw invalidGrantError('DPoP key does not match the request')
  }

  const parameters = request.parameters as {
    redirect_uri?: unknown
    code_challenge?: unknown
  }
  if (parameters.redirect_uri !== redirectUri) {
    throw invalidGrantError('redirect_uri does not match the request')
  }
  const challenge =
    typeof parameters.code_challenge === 'string'
      ? parameters.code_challenge
      : null
  if (!challenge || hashOAuthToken(codeVerifier) !== challenge) {
    throw invalidGrantError('PKCE verification failed')
  }
  // The permissions PAR expanded and the screen showed; a refresh keeps them.
  const grantedScope = getPdsOAuthGrantedScope(request.parameters)
  // Consent records `space:` only for an account allowed Spaces then, so an
  // account allowed since (within the code's minute) has an approval without
  // them: it gets a token without them, and a fresh consent adds them. The
  // allow flag is read once, for both. The same fallback serves a grant
  // whose resolved `self` would pass the length limit.
  const spaces = isPdsSpacesAllowedOnDomain(domain, request.did)
  const withoutSpaces = withoutPdsSpacePermissions(grantedScope)
  const approvals =
    spaces && withoutSpaces !== grantedScope
      ? [grantedScope, withoutSpaces]
      : [withoutSpaces]

  const sessionId = parsed.id
  const refreshToken = `${sessionId}.${crypto.randomBytes(24).toString('base64url')}`
  const { expiresAt, refreshExpiresAt } = sessionLifetimes(clientAuth, now)
  let scope = ''
  let created = false
  let checked = false
  for (const approvedScope of approvals) {
    scope = resolvePdsOAuthTokenScope(approvedScope, {
      did: request.did,
      spaces
    })
    // Resolving `self` lengthens the scope: a token past the limit would not
    // fit a header, so that attempt is skipped.
    if (scope.length > PDS_OAUTH_MAX_GRANTED_SCOPE_LENGTH) {
      // The token response's scope shows the app what it got.
      logger.warn({
        message:
          'Bluesky OAuth space permissions left out: the resolved scope is too long',
        domain,
        clientId: client.clientId,
        length: scope.length
      })
      continue
    }
    checked = true
    // Consent recorded the approval; Sign out removes it with the app's
    // sessions. The session is made only while the approval still covers
    // what was shown (before `self` was resolved).
    created = Boolean(
      await database.createApprovedPdsOAuthSession({
        id: sessionId,
        did: request.did,
        domain,
        clientId: client.clientId,
        clientAuth,
        scope,
        approvedScope,
        dpopJkt: jkt,
        refreshTokenHash: hashOAuthToken(refreshToken),
        refreshExpiresAt,
        expiresAt
      })
    )
    if (created) break
  }
  if (!created) {
    throw invalidGrantError(
      checked
        ? 'The app is no longer allowed for this account'
        : 'This app asks for more permissions than can be granted'
    )
  }

  return {
    access_token: signOAuthAccessToken({
      keys,
      issuer,
      audience: requireAudience(domain),
      did: request.did,
      scope,
      clientId: client.clientId,
      sessionId,
      jkt,
      now
    }),
    token_type: 'DPoP',
    expires_in: PDS_OAUTH_ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope,
    sub: request.did
  }
}

const refreshRefreshToken = async ({
  database,
  domain,
  issuer,
  client,
  clientAuth,
  jkt,
  params,
  keys,
  now
}: {
  database: Database
  domain: string
  issuer: string
  client: PdsOAuthClient
  clientAuth: PdsOAuthClientAuthentication
  jkt: string
  params: URLSearchParams
  keys: PdsSessionKeys
  now: number
}): Promise<PdsOAuthTokenResult> => {
  const refreshToken = params.get('refresh_token')
  if (!refreshToken) throw invalidGrantError('refresh_token is required')
  const parsed = splitOAuthToken(refreshToken)
  if (!parsed) throw invalidGrantError('Invalid refresh token')

  const hash = hashOAuthToken(refreshToken)
  const session = await database.getPdsOAuthSessionByRefreshTokenHash({
    refreshTokenHash: hash
  })
  if (!session) {
    // A live session with this id means an old token was presented: reuse
    // detection ends the session, but only when it is this client's, on this
    // domain, bound to this DPoP key.
    const live = await database.getPdsOAuthSession({ id: parsed.id })
    if (
      live &&
      live.domain === domain &&
      live.clientId === client.clientId &&
      live.dpopJkt === jkt
    ) {
      await database.deletePdsOAuthSession({ id: live.id })
    }
    throw invalidGrantError('Refresh token is invalid or already used')
  }
  if (session.domain !== domain || session.clientId !== client.clientId) {
    throw invalidGrantError('Refresh token does not belong to this client')
  }
  if (session.expiresAt <= now || session.refreshExpiresAt <= now) {
    throw invalidGrantError('Refresh token has expired')
  }
  if (!sameClientAuthentication(session.clientAuth, clientAuth)) {
    throw invalidGrantError('Client authentication does not match the session')
  }
  if (session.dpopJkt !== jkt) {
    throw invalidGrantError('DPoP key does not match the session')
  }
  await requireActiveAccount(database, { did: session.did, domain })

  const nextRefreshToken = `${session.id}.${crypto.randomBytes(24).toString('base64url')}`
  const confidential = session.clientAuth.method === 'private_key_jwt'
  const refreshExpiresAt = confidential
    ? Math.min(now + CONFIDENTIAL_REFRESH_TTL_MS, session.expiresAt)
    : session.expiresAt
  const rotated = await database.rotatePdsOAuthSession({
    id: session.id,
    expectedRefreshTokenHash: hash,
    nextRefreshTokenHash: hashOAuthToken(nextRefreshToken),
    refreshExpiresAt,
    lastUsedAt: now
  })
  if (!rotated) throw invalidGrantError('Refresh token was already used')

  // A switch turned off, or a DID taken off the list, since the grant drops
  // its `space:` permissions from new tokens; the stored grant keeps them.
  const scope = tokenScopeFor(session.scope, session.did, domain)
  return {
    access_token: signOAuthAccessToken({
      keys,
      issuer,
      audience: requireAudience(domain),
      did: session.did,
      scope,
      clientId: session.clientId,
      sessionId: session.id,
      jkt,
      now
    }),
    token_type: 'DPoP',
    expires_in: PDS_OAUTH_ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: nextRefreshToken,
    scope,
    sub: session.did
  }
}

/**
 * The token endpoint: `authorization_code` (single-use code, PKCE, the PAR's
 * DPoP key and client authentication) or `refresh_token` (rotation, reuse
 * detection, the session's DPoP key and client authentication). Answers a
 * DPoP-bound access token and a refresh token.
 */
export const handlePdsOAuthToken = async ({
  database,
  domain,
  issuer,
  params,
  dpopProof,
  method,
  url,
  now = Date.now()
}: {
  database: Database
  domain: string
  issuer: string
  params: URLSearchParams
  dpopProof: string | null
  method: string
  url: string
  now?: number
}): Promise<PdsOAuthTokenResult> => {
  const clientId = params.get('client_id')
  if (!clientId) {
    throw new PdsOAuthError('invalid_request', 'client_id is required')
  }
  const client = await resolvePdsOAuthClient(clientId)

  // The DPoP proof first: a `use_dpop_nonce` answer must not spend a
  // private_key_jwt assertion's jti, because the client retries the same body.
  if (!dpopProof) throw invalidDpopProofError('DPoP proof is required')
  const keys = getPdsSessionKeys()
  if (!keys)
    throw new PdsOAuthError('invalid_request', 'OAuth is not configured')
  const { jkt } = await verifyDpopProof({
    database,
    proof: dpopProof,
    method,
    url,
    keys,
    now
  })

  const clientAuth = await authenticatePdsOAuthClient({
    database,
    client,
    issuer,
    params,
    now
  })

  const grantType = params.get('grant_type')
  if (grantType === 'authorization_code') {
    return exchangeAuthorizationCode({
      database,
      domain,
      issuer,
      client,
      clientAuth,
      jkt,
      params,
      keys,
      now
    })
  }
  if (grantType === 'refresh_token') {
    return refreshRefreshToken({
      database,
      domain,
      issuer,
      client,
      clientAuth,
      jkt,
      params,
      keys,
      now
    })
  }
  throw new PdsOAuthError('unsupported_grant_type', 'Unsupported grant_type')
}
