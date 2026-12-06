import type { Database } from '@/lib/database/types'

import { type PdsOAuthClient, getClientJwks } from './clientMetadata'
import { invalidClientError } from './errors'
import { decodeJwtPart, verifyJwtWithJwk } from './jose'
import { consumeOAuthJti } from './jti'

const CLIENT_ASSERTION_TYPE =
  'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
const ASSERTION_MAX_LIFETIME_SECONDS = 60
const ASSERTION_JTI_WINDOW_MS = 120_000
// The asymmetric algorithms a client assertion may use; the metadata names one.
const CLIENT_ASSERTION_ALGS = ['ES256', 'ES256K']
const ASSERTION_CLOCK_SKEW_SECONDS = 30

export type PdsOAuthClientAuthentication =
  { method: 'none' } | { method: 'private_key_jwt'; kid: string }

/**
 * Authenticates the client of a token-endpoint request: `none` (no assertion)
 * or `private_key_jwt` (a `client_assertion` signed by a key in the client's
 * JWKS, `iss`=`sub`=client_id, `aud`=issuer, at most a minute of life, single
 * use). Returns how it authenticated, which a session records.
 */
export const authenticatePdsOAuthClient = async ({
  database,
  client,
  issuer,
  params,
  now = Date.now()
}: {
  database: Database
  client: PdsOAuthClient
  issuer: string
  params: URLSearchParams
  now?: number
}): Promise<PdsOAuthClientAuthentication> => {
  const method = client.metadata.token_endpoint_auth_method
  if (method === 'none') {
    if (params.has('client_assertion') || params.has('client_assertion_type')) {
      throw invalidClientError()
    }
    return { method: 'none' }
  }

  if (params.get('client_assertion_type') !== CLIENT_ASSERTION_TYPE) {
    throw invalidClientError()
  }
  const assertion = params.get('client_assertion')
  if (!assertion) throw invalidClientError()
  const parts = assertion.split('.')
  if (parts.length !== 3) throw invalidClientError()
  const header = decodeJwtPart(parts[0])
  if (
    !header ||
    typeof header.alg !== 'string' ||
    typeof header.kid !== 'string'
  ) {
    throw invalidClientError()
  }
  // The metadata names the one algorithm this client signs with; the header
  // must match it, and it must be an asymmetric one.
  const expectedAlg = client.metadata.token_endpoint_auth_signing_alg
  if (
    !expectedAlg ||
    !CLIENT_ASSERTION_ALGS.includes(expectedAlg) ||
    header.alg !== expectedAlg
  ) {
    throw invalidClientError()
  }

  const jwks = await getClientJwks(client)
  const jwk = jwks.find((key) => (key as { kid?: string }).kid === header.kid)
  if (!jwk) throw invalidClientError()

  let payload: Record<string, unknown>
  try {
    payload = await verifyJwtWithJwk(assertion, jwk, { alg: expectedAlg })
  } catch {
    throw invalidClientError()
  }

  if (payload.iss !== client.clientId || payload.sub !== client.clientId) {
    throw invalidClientError()
  }
  if (payload.aud !== issuer) throw invalidClientError()
  if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') {
    throw invalidClientError()
  }
  if (payload.exp <= payload.iat) throw invalidClientError()
  if (payload.exp <= now / 1000) throw invalidClientError()
  if (payload.iat > now / 1000 + ASSERTION_CLOCK_SKEW_SECONDS) {
    throw invalidClientError()
  }
  if (payload.exp - payload.iat > ASSERTION_MAX_LIFETIME_SECONDS) {
    throw invalidClientError()
  }
  if (typeof payload.jti !== 'string' || payload.jti.length === 0) {
    throw invalidClientError()
  }
  const spent = await consumeOAuthJti(database, {
    kind: 'client-assertion',
    scope: client.clientId,
    jti: payload.jti,
    windowMs: ASSERTION_JTI_WINDOW_MS
  })
  if (!spent) throw invalidClientError()
  return { method: 'private_key_jwt', kid: header.kid }
}

/** Whether two authentications used the same method (and key, when one). */
export const sameClientAuthentication = (
  a: PdsOAuthClientAuthentication,
  b: PdsOAuthClientAuthentication
): boolean =>
  a.method === b.method &&
  (a.method !== 'private_key_jwt' ||
    (b.method === 'private_key_jwt' && a.kid === b.kid))
