import { isValidDid } from '@atproto/syntax'

import type { Database } from '@/lib/database/types'
import { getPdsBearerToken } from '@/lib/services/pds/bearerAuth'
import { PdsError } from '@/lib/services/pds/errors'
import { consumeOAuthJti } from '@/lib/services/pds/oauth/jti'
import {
  SERVICE_AUTH_CLOCK_SKEW_SECONDS,
  decodeJwtJson,
  isServiceAuthSignedBy
} from '@/lib/services/pds/serviceAuth'

import { resolvePdsSpaceSigningKey } from './didKeys'

// Service auth another server sends about a space: a token the issuer's own
// `#atproto` key signs, looked up by DID, unlike the tokens hosted accounts
// sign for this PDS (`../serviceAuth.ts`). Error names are the reference
// PDS's; the token is never logged.

// How far ahead a token may expire, so its spent `jti` need not be kept for
// longer. The reference signs for 60 seconds and sets no cap.
const MAX_LIFETIME_SECONDS = 60 * 60

const authError = (message: string, code: string) =>
  new PdsError(message, code, 401)

export type PdsInboundServiceClaims = { iss: string; aud: string }

const parseToken = (req: Request, lxm: string) => {
  const token = getPdsBearerToken(req)
  if (!token) throw authError('missing jwt', 'MissingJwt')
  const parts = token.split('.')
  const header = decodeJwtJson(parts[0])
  const claims = decodeJwtJson(parts[1])
  if (
    parts.length !== 3 ||
    !header ||
    typeof header.alg !== 'string' ||
    !header.alg ||
    !claims ||
    typeof claims.iss !== 'string' ||
    typeof claims.aud !== 'string' ||
    typeof claims.exp !== 'number' ||
    typeof claims.jti !== 'string' ||
    !claims.jti
  ) {
    throw authError('poorly formatted jwt', 'BadJwt')
  }
  if (header.typ !== undefined && header.typ !== 'JWT') {
    throw authError('Invalid jwt type', 'BadJwtType')
  }
  const { iss, aud, exp, jti } = claims
  const now = Date.now() / 1000
  if (now > exp) throw authError('jwt expired', 'JwtExpired')
  if (exp > now + MAX_LIFETIME_SECONDS + SERVICE_AUTH_CLOCK_SKEW_SECONDS) {
    throw authError('jwt lifetime is too long', 'BadJwtLifetime')
  }
  if (claims.lxm !== lxm) {
    throw authError(
      `bad jwt lexicon method ("lxm"). must match: ${lxm}`,
      'BadJwtLexiconMethod'
    )
  }
  if (!isValidDid(iss))
    throw authError('jwt iss is not a valid did', 'BadJwtIss')
  return {
    alg: header.alg,
    claims: { iss, aud },
    exp,
    jti,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: parts[2]
  }
}

/**
 * Checks the request's service auth for the method `lxm`, and answers what
 * `readTarget` read once the token is verified. `readTarget` gets the token's
 * unverified claims, only to refuse a call about an account that is not here
 * (or may not use Spaces) before the issuer's key is looked up; a `Response`
 * it answers is the refusal. Then the signature is checked with the issuer's
 * key (`BadJwtSignature`; read again once in case it changed) and the `jti`
 * is spent (`JwtReplayed`), so a token is good for one call.
 */
export const requirePdsInboundServiceAuth = async <T>(
  database: Database,
  req: Request,
  lxm: string,
  readTarget: (claims: PdsInboundServiceClaims) => Promise<T | Response>
): Promise<T | Response> => {
  const token = parseToken(req, lxm)
  const { iss, aud } = token.claims
  const target = await readTarget(token.claims)
  if (target instanceof Response) return target

  const isSignedBy = (key: string) =>
    isServiceAuthSignedBy(token, key, { alg: token.alg, allowMalleable: true })
  // A service's audience names the account before the `#`.
  const about = aud.split('#')[0]
  const key = await resolvePdsSpaceSigningKey(database, req, iss, { about })
  if (!(await isSignedBy(key))) {
    const fresh = await resolvePdsSpaceSigningKey(database, req, iss, {
      about,
      forceRefresh: true
    })
    if (fresh === key || !(await isSignedBy(fresh))) {
      throw authError(
        'jwt signature does not match jwt issuer',
        'BadJwtSignature'
      )
    }
  }
  const unused = await consumeOAuthJti(database, {
    kind: 'space-service',
    scope: iss,
    jti: token.jti,
    windowMs: Math.max(0, token.exp * 1000 - Date.now()) + 60_000
  })
  if (!unused) throw authError('jwt has already been used', 'JwtReplayed')
  return target
}
