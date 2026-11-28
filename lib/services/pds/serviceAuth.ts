import type { Keypair } from '@atproto/crypto'
import crypto from 'node:crypto'

import {
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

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
  timeoutInMilliseconds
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
}): Promise<SafeRemoteFetchResult> => {
  const token = auth ? await createServiceAuthToken(auth) : null
  return safeRemoteFetch({
    url: new URL(path, origin).href,
    method,
    headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers,
    ...(body !== undefined ? { body } : {}),
    ...(bodyBytes !== undefined ? { bodyBytes } : {}),
    maxRedirects: 0,
    allowCrossHostRedirects: false,
    maxBodyBytes,
    timeoutInMilliseconds
  })
}
