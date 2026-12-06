import { calculateJwkThumbprint } from 'jose'
import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'

import type { PdsSessionKeys } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'

import { PdsOAuthDpopNonceError, invalidDpopProofError } from './errors'
import { decodeJwtPart, isPublicJwk, verifyJwtWithJwk } from './jose'
import { consumeOAuthJti } from './jti'

// The reference's DPOP_NONCE_MAX_AGE: a nonce is accepted for the window it
// was minted in and the one either side, so three minutes.
const NONCE_WINDOW_MS = 60_000
const NONCE_LABEL = 'atproto-oauth-dpop-nonce'
// The server nonce bounds a proof's freshness, so `iat` only has to fall within
// the nonce's three-minute life: a client whose clock is off by more than a few
// seconds can still sign in (@atproto/oauth-client never retries a refused iat).
export const PROOF_MAX_SKEW_SECONDS = (3 * NONCE_WINDOW_MS) / 1000
const DPOP_ALGORITHMS = ['ES256', 'ES256K']
// A proof is acceptable from `iat - skew` to `iat + skew`, so a spent jti is
// remembered for that whole span and a replay never outlives it.
const PROOF_JTI_WINDOW_MS = 2 * PROOF_MAX_SKEW_SECONDS * 1000

const deriveNonceKey = (secret: Buffer): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), NONCE_LABEL, 32))

const nonceForWindow = (key: Buffer, window: number): string =>
  createHmac('sha256', key).update(String(window)).digest('base64url')

/** The nonce for the current window, sent on every OAuth answer. */
export const getDpopNonce = (
  keys: PdsSessionKeys,
  now: number = Date.now()
): string =>
  nonceForWindow(
    deriveNonceKey(keys.current.key),
    Math.floor(now / NONCE_WINDOW_MS)
  )

const isDpopNonceValid = (
  keys: PdsSessionKeys,
  nonce: string,
  now: number
): boolean => {
  const key = deriveNonceKey(keys.current.key)
  const window = Math.floor(now / NONCE_WINDOW_MS)
  const actual = Buffer.from(nonce)
  return [window - 1, window, window + 1].some((candidate) => {
    const expected = Buffer.from(nonceForWindow(key, candidate))
    return (
      expected.length === actual.length && timingSafeEqual(expected, actual)
    )
  })
}

export type DpopProofResult = { jkt: string; jti: string }

/**
 * Verifies a DPoP proof for `method` and `url` (the full `https://<pds
 * hostname><path>` with no query or fragment). `accessToken` is set on a
 * resource request, where the proof must carry its `ath`. Throws
 * `PdsOAuthDpopNonceError` for a missing or stale nonce, and
 * `invalid_dpop_proof` for anything else.
 */
export const verifyDpopProof = async ({
  database,
  proof,
  method,
  url,
  accessToken,
  keys,
  now = Date.now()
}: {
  database: Database
  proof: string
  method: string
  url: string
  accessToken?: string
  keys: PdsSessionKeys
  now?: number
}): Promise<DpopProofResult> => {
  const parts = proof.split('.')
  if (parts.length !== 3) throw invalidDpopProofError()
  const header = decodeJwtPart(parts[0])
  if (!header || header.typ !== 'dpop+jwt') throw invalidDpopProofError()
  const alg = header.alg
  if (typeof alg !== 'string' || !DPOP_ALGORITHMS.includes(alg)) {
    throw invalidDpopProofError()
  }
  if (!isPublicJwk(header.jwk)) throw invalidDpopProofError()

  let payload: Record<string, unknown>
  try {
    payload = await verifyJwtWithJwk(proof, header.jwk, {
      alg,
      typ: 'dpop+jwt'
    })
  } catch {
    throw invalidDpopProofError()
  }

  if (
    typeof payload.htm !== 'string' ||
    payload.htm.toUpperCase() !== method.toUpperCase()
  ) {
    throw invalidDpopProofError('DPoP proof htm does not match the request')
  }
  if (typeof payload.htu !== 'string' || payload.htu !== url) {
    throw invalidDpopProofError('DPoP proof htu does not match the request')
  }
  if (
    typeof payload.iat !== 'number' ||
    Math.abs(now / 1000 - payload.iat) > PROOF_MAX_SKEW_SECONDS
  ) {
    throw invalidDpopProofError('DPoP proof iat is outside the allowed window')
  }
  if (typeof payload.jti !== 'string' || payload.jti.length === 0) {
    throw invalidDpopProofError()
  }
  if (
    typeof payload.nonce !== 'string' ||
    !isDpopNonceValid(keys, payload.nonce, now)
  ) {
    throw new PdsOAuthDpopNonceError()
  }
  if (accessToken !== undefined) {
    const expectedAth = createHash('sha256')
      .update(accessToken)
      .digest('base64url')
    if (payload.ath !== expectedAth) {
      throw invalidDpopProofError('DPoP proof ath does not match the token')
    }
  }

  const jkt = await calculateJwkThumbprint(header.jwk, 'sha256')
  const spent = await consumeOAuthJti(database, {
    kind: 'dpop',
    scope: jkt,
    jti: payload.jti,
    windowMs: PROOF_JTI_WINDOW_MS
  })
  if (!spent) throw invalidDpopProofError('DPoP proof was already used')
  return { jkt, jti: payload.jti }
}

/** The `DPoP` header of a request, or null. */
export const getDpopProof = (req: Request): string | null =>
  req.headers.get('dpop')

/** The `Authorization: DPoP <token>` access token, or null. */
export const getDpopAccessToken = (req: Request): string | null => {
  const match = req.headers.get('authorization')?.match(/^DPoP +(\S+)$/i)
  return match ? match[1] : null
}
