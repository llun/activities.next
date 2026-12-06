import crypto from 'node:crypto'

import { type PdsSessionKeys, getPdsSessionKeys } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'
import {
  PdsExpiredTokenError,
  PdsInvalidTokenError
} from '@/lib/services/pds/errors'
import {
  type PdsSessionStatus,
  getHostedSessionPrincipal,
  pdsAccountStatusError
} from '@/lib/services/pds/principal'
import {
  getPdsAudience,
  signPdsSessionJwt,
  verifyPdsSessionJwt
} from '@/lib/services/pds/sessions'

import { getDpopAccessToken, getDpopProof, verifyDpopProof } from './dpop'
import { invalidDpopProofError } from './errors'
import { getPdsOAuthIssuer, isPdsOAuthEnabled } from './gate'

/** An OAuth access token's lifetime (1 hour, as the reference provider). */
export const PDS_OAUTH_ACCESS_TOKEN_TTL_SECONDS = 3600
/** The scope that lets an OAuth session use direct messages. */
export const PDS_OAUTH_CHAT_SCOPE = 'transition:chat.bsky'
/** The scope that gives an OAuth session app-password-level access. */
export const PDS_OAUTH_GENERIC_SCOPE = 'transition:generic'
/** The scope that lets an OAuth session read the account's email. */
export const PDS_OAUTH_EMAIL_SCOPE = 'transition:email'
const ACCESS_TYP = 'at+jwt'

/** Whether a space-separated OAuth scope list contains `name`. */
export const hasOAuthScope = (scope: string, name: string): boolean =>
  scope.split(' ').includes(name)

export type PdsOAuthAccessTokenClaims = {
  iss: string
  aud: string
  sub: string
  scope: string
  client_id: string
  sid: string
  cnf: { jkt: string }
  jti: string
  iat: number
  exp: number
}

/** What a verified OAuth resource request names. */
export type PdsOAuthResourcePrincipal = {
  did: string
  sessionId: string
  scope: string
  clientId: string
  status: PdsSessionStatus
}

/**
 * Signs an OAuth access token: an HS256 JWT with the PDS session keys, `typ`
 * `at+jwt`, bound to the client's DPoP key (`cnf.jkt`) and to its OAuth
 * session (`sid`).
 */
export const signOAuthAccessToken = ({
  keys,
  issuer,
  audience,
  did,
  scope,
  clientId,
  sessionId,
  jkt,
  now = Date.now()
}: {
  keys: PdsSessionKeys
  issuer: string
  audience: string
  did: string
  scope: string
  clientId: string
  sessionId: string
  jkt: string
  now?: number
}): string => {
  const nowSeconds = Math.floor(now / 1000)
  return signPdsSessionJwt(keys, ACCESS_TYP, {
    iss: issuer,
    aud: audience,
    sub: did,
    scope,
    client_id: clientId,
    sid: sessionId,
    cnf: { jkt },
    jti: crypto.randomBytes(24).toString('base64url'),
    iat: nowSeconds,
    exp: nowSeconds + PDS_OAUTH_ACCESS_TOKEN_TTL_SECONDS
  })
}

/**
 * Verifies an OAuth access token for `domain`'s PDS: its signature and `typ`,
 * its issuer and audience, its expiry, and that the OAuth session it names
 * still exists, belongs to the token's subject and client, is bound to the
 * same DPoP key and has not expired.
 */
export const verifyOAuthAccessToken = async (
  database: Database,
  token: string,
  { domain, now = Date.now() }: { domain: string; now?: number }
): Promise<PdsOAuthAccessTokenClaims> => {
  const claims = verifyPdsSessionJwt(token, { typ: ACCESS_TYP })
  const audience = getPdsAudience(domain)
  const issuer = getPdsOAuthIssuer(domain)
  if (!audience || !issuer) throw new PdsInvalidTokenError()

  const cnf = claims.cnf
  const jkt =
    typeof cnf === 'object' && cnf !== null
      ? (cnf as { jkt?: unknown }).jkt
      : undefined
  if (
    claims.iss !== issuer ||
    claims.aud !== audience ||
    typeof claims.sub !== 'string' ||
    typeof claims.scope !== 'string' ||
    typeof claims.client_id !== 'string' ||
    typeof claims.sid !== 'string' ||
    typeof claims.jti !== 'string' ||
    typeof claims.iat !== 'number' ||
    typeof claims.exp !== 'number' ||
    typeof jkt !== 'string'
  ) {
    throw new PdsInvalidTokenError()
  }
  if (now / 1000 >= claims.exp) throw new PdsExpiredTokenError()

  const session = await database.getPdsOAuthSession({ id: claims.sid })
  if (
    !session ||
    session.did !== claims.sub ||
    session.domain !== domain ||
    session.clientId !== claims.client_id ||
    session.dpopJkt !== jkt ||
    session.expiresAt <= now
  ) {
    throw new PdsInvalidTokenError()
  }
  // The live row's scope, not the token's claim: a session's grants are what
  // the database says they are.
  return { ...claims, scope: session.scope } as PdsOAuthAccessTokenClaims
}

/**
 * The session an access token names, without checking its expiry: revoke
 * accepts an expired token too. Null when the token is not one of ours.
 */
export const getOAuthAccessTokenSession = (
  token: string,
  { domain }: { domain: string }
): { sessionId: string; clientId: string } | null => {
  try {
    const claims = verifyPdsSessionJwt(token, { typ: ACCESS_TYP })
    if (
      claims.aud === getPdsAudience(domain) &&
      claims.iss === getPdsOAuthIssuer(domain) &&
      typeof claims.sid === 'string' &&
      typeof claims.client_id === 'string'
    ) {
      return { sessionId: claims.sid, clientId: claims.client_id }
    }
  } catch {
    // Not an access token of this PDS.
  }
  return null
}

/**
 * The OAuth principal of a resource request, or null when it carries no
 * `Authorization: DPoP` token (the app-password `Bearer` path). Verifies the
 * DPoP proof (with `ath`) and the access token, checks the proof's key is the
 * token's, and that the account may still act on `domain`'s PDS.
 */
export const verifyPdsOAuthResourceRequest = async ({
  database,
  req,
  domain,
  path,
  allowInactive = false,
  now = Date.now()
}: {
  database: Database
  req: Request
  domain: string
  path: string
  allowInactive?: boolean
  now?: number
}): Promise<PdsOAuthResourcePrincipal | null> => {
  const token = getDpopAccessToken(req)
  if (!token) return null
  if (!(await isPdsOAuthEnabled(database, domain))) {
    throw new PdsInvalidTokenError()
  }
  // The token's signature and claims first: a bogus token must not spend a
  // DPoP proof's jti (a rate-limit row) before it is refused.
  const claims = await verifyOAuthAccessToken(database, token, { domain, now })
  const proof = getDpopProof(req)
  if (!proof) throw invalidDpopProofError('DPoP proof is required')
  const keys = getPdsSessionKeys()
  const issuer = getPdsOAuthIssuer(domain)
  if (!keys || !issuer) throw new PdsInvalidTokenError()

  const { jkt } = await verifyDpopProof({
    database,
    proof,
    method: req.method,
    url: `${issuer}${path}`,
    accessToken: token,
    keys,
    now
  })
  if (claims.cnf.jkt !== jkt) {
    throw invalidDpopProofError('DPoP key does not match the access token')
  }
  const { status } = await getHostedSessionPrincipal(database, {
    did: claims.sub,
    domain
  })
  if (status !== 'active' && !allowInactive) {
    throw pdsAccountStatusError(claims.sub, status)
  }
  return {
    did: claims.sub,
    sessionId: claims.sid,
    scope: claims.scope,
    clientId: claims.client_id,
    status
  }
}
