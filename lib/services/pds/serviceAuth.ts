import { type Keypair, verifySignature } from '@atproto/crypto'
import { isValidDid } from '@atproto/syntax'
import crypto from 'node:crypto'

import {
  type SafeRemoteFetch,
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import { PdsError } from './errors'

// atproto inter-service auth (https://atproto.com/specs/xrpc#inter-service-authentication-jwt):
// a short-lived compact JWS the account's repo signing key signs, bound to one
// XRPC method by `lxm`. @atproto/xrpc-server is not installed; this is the
// small part of its `createServiceJwt` hosted accounts need.

export const SERVICE_AUTH_TTL_SECONDS = 60

const toBase64UrlJson = (value: unknown) =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

/**
 * A service-auth token from `iss` (the account's DID) to `aud` (the service
 * DID, without a `#service` fragment) for the `lxm` method, valid for 60
 * seconds unless `exp` (unix seconds) says otherwise; callers cap `exp`.
 * ES256K: the repo signing key is secp256k1, and `keypair.sign` hashes with
 * SHA-256 and returns the compact low-S signature JWS expects.
 * The token is a bearer credential: never log it.
 */
export const createServiceAuthToken = async ({
  keypair,
  iss,
  aud,
  lxm,
  exp,
  now = Date.now()
}: {
  keypair: Pick<Keypair, 'sign'>
  iss: string
  aud: string
  lxm: string
  exp?: number
  now?: number
}): Promise<string> => {
  const iat = Math.floor(now / 1000)
  const header = { typ: 'JWT', alg: 'ES256K' }
  const payload = {
    iss,
    aud,
    lxm,
    exp: exp ?? iat + SERVICE_AUTH_TTL_SECONDS,
    iat,
    jti: crypto.randomBytes(16).toString('hex')
  }
  const signingInput = `${toBase64UrlJson(header)}.${toBase64UrlJson(payload)}`
  const signature = await keypair.sign(Buffer.from(signingInput, 'utf8'))
  return `${signingInput}.${Buffer.from(signature).toString('base64url')}`
}

/** How far a service token's `iat` may be ahead of this server's clock. */
export const SERVICE_AUTH_CLOCK_SKEW_SECONDS = 30

const BASE64URL = /^[A-Za-z0-9_-]+$/

/** A JWT part's JSON object, or null when it is not one. */
export const decodeJwtJson = (part: string | undefined) => {
  if (!part || !BASE64URL.test(part)) return null
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part, 'base64url').toString('utf8')
    )
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** Whether a bearer token is shaped as a service-auth token (ES256K JWS). */
export const isServiceAuthToken = (token: string): boolean =>
  decodeJwtJson(token.split('.')[0])?.alg === 'ES256K'

const invalidServiceToken = (message: string) =>
  new PdsError(message, 'InvalidToken', 401)

/** One answer for an unknown issuer and a bad signature, so neither leaks. */
export const INVALID_SERVICE_TOKEN = 'Invalid service token'

export type ServiceAuthClaims = {
  iss: string
  aud: string
  lxm: string
  iat: number
  exp: number
  jti: string
}

export type ParsedServiceAuthToken = {
  claims: ServiceAuthClaims
  signingInput: string
  signature: string
}

/**
 * The free, stateless half of checking a service-auth token in
 * `createServiceAuthToken`'s format: ES256K, `typ` JWT, `aud` and `lxm` as
 * expected, finite `iat` and `exp` with `exp` after `iat`, `iat` not ahead of
 * the clock (30 s skew), `exp` in the future and at most `maxLifetimeSeconds`
 * after `iat`. Touches no database; `verifyServiceAuthSignature` does the
 * rest. Throws 401 `InvalidToken`.
 */
export const parseServiceAuthToken = (
  token: string,
  {
    aud,
    lxm,
    maxLifetimeSeconds,
    now = Date.now()
  }: { aud: string; lxm: string; maxLifetimeSeconds: number; now?: number }
): ParsedServiceAuthToken => {
  const parts = token.split('.')
  if (parts.length !== 3) throw invalidServiceToken('Malformed service token')
  const header = decodeJwtJson(parts[0])
  const claims = decodeJwtJson(parts[1])
  if (!header || header.alg !== 'ES256K' || header.typ !== 'JWT' || !claims) {
    throw invalidServiceToken('Malformed service token')
  }
  const { iss, iat, exp, jti } = claims
  if (
    typeof iss !== 'string' ||
    !isValidDid(iss) ||
    typeof iat !== 'number' ||
    !Number.isFinite(iat) ||
    typeof exp !== 'number' ||
    !Number.isFinite(exp) ||
    exp <= iat ||
    typeof jti !== 'string' ||
    !jti
  ) {
    throw invalidServiceToken('Malformed service token')
  }
  if (claims.aud !== aud) throw invalidServiceToken('Wrong service token aud')
  if (claims.lxm !== lxm) throw invalidServiceToken('Wrong service token lxm')
  const nowSeconds = now / 1000
  if (exp <= nowSeconds) throw invalidServiceToken('Service token has expired')
  if (iat > nowSeconds + SERVICE_AUTH_CLOCK_SKEW_SECONDS) {
    throw invalidServiceToken('Service token iat is in the future')
  }
  if (exp - iat > maxLifetimeSeconds) {
    throw invalidServiceToken('Service token lives too long')
  }
  return {
    claims: { iss, aud, lxm, iat, exp, jti },
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: parts[2]
  }
}

/**
 * Whether `signature` is `didKey`'s over a token's `signingInput`, with the
 * `alg` its header names (which must be the key's own). `allowMalleable` takes
 * a high-S signature too, as the reference PDS does for another service's
 * token; only for one whose `jti` is spent.
 */
export const isServiceAuthSignedBy = async (
  { signingInput, signature }: { signingInput: string; signature: string },
  didKey: string,
  { alg, allowMalleable = false }: { alg: string; allowMalleable?: boolean }
): Promise<boolean> => {
  try {
    return (
      BASE64URL.test(signature) &&
      (await verifySignature(
        didKey,
        Buffer.from(signingInput, 'utf8'),
        Buffer.from(signature, 'base64url'),
        { jwtAlg: alg, allowMalleableSig: allowMalleable }
      ))
    )
  } catch {
    // A key or signature verifySignature cannot read is a bad token.
    return false
  }
}

/**
 * Refuses a parsed token that the public did:key `didKey` did not sign (the
 * repo's stored key, never one from a DID document). Throws 401
 * `InvalidToken`.
 */
export const verifyServiceAuthSignature = async (
  parsed: ParsedServiceAuthToken,
  didKey: string
): Promise<void> => {
  if (!(await isServiceAuthSignedBy(parsed, didKey, { alg: 'ES256K' }))) {
    throw invalidServiceToken(INVALID_SERVICE_TOKEN)
  }
}

/**
 * Calls the XRPC `path` (`/xrpc/<nsid>?query`) on a configured service
 * `origin` as the account `iss`, with a fresh 60-second service-auth token for
 * `lxm` when `keypair` is given (none for a public method). Through
 * `safeRemoteFetch` with no redirects; `headers` must not carry the caller's
 * own credentials. Throws what `safeRemoteFetch` throws.
 */
export const fetchAtprotoService = async ({
  origin,
  path,
  method,
  headers,
  body,
  bodyBytes,
  auth,
  maxBodyBytes,
  timeoutInMilliseconds,
  signal,
  fetch = safeRemoteFetch
}: {
  origin: string
  path: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
  bodyBytes?: Uint8Array
  auth?: {
    keypair: Pick<Keypair, 'sign'>
    iss: string
    aud: string
    lxm: string
  }
  maxBodyBytes: number
  timeoutInMilliseconds: number
  /** One deadline for the whole call: the timeout above is per phase. */
  signal?: AbortSignal
  /** `safeRemoteFetch`, unless the host is one an app chose. */
  fetch?: SafeRemoteFetch
}): Promise<SafeRemoteFetchResult> => {
  const token = auth ? await createServiceAuthToken(auth) : null
  return fetch({
    url: new URL(path, origin).href,
    method,
    headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers,
    ...(body !== undefined ? { body } : {}),
    ...(bodyBytes !== undefined ? { bodyBytes } : {}),
    maxRedirects: 0,
    allowCrossHostRedirects: false,
    maxBodyBytes,
    // A configured service; `outsideServiceFetch` never reuses a connection.
    reuseConnections: true,
    timeoutInMilliseconds,
    ...(signal ? { signal } : {})
  })
}
