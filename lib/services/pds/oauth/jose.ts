import { JoseKey } from '@atproto/jwk-jose'
import type { JWK, JWTPayload } from 'jose'

const BASE64URL = /^[A-Za-z0-9_-]+$/
const PRIVATE_JWK_FIELDS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth']

/** A JWT part as a JSON object, or null when it is not one. */
export const decodeJwtPart = (part: string): Record<string, unknown> | null => {
  if (!BASE64URL.test(part)) return null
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

/** A JWK with no private key material, as a DPoP proof header carries it. */
export const isPublicJwk = (value: unknown): value is JWK => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const jwk = value as Record<string, unknown>
  if (typeof jwk.kty !== 'string') return false
  return !PRIVATE_JWK_FIELDS.some((field) => field in jwk)
}

/** Verifies a JWT against one JWK, returning its claims or throwing. */
export const verifyJwtWithJwk = async (
  token: string,
  jwk: JWK,
  { alg, typ }: { alg: string; typ?: string }
): Promise<JWTPayload> => {
  // @atproto/jwk-jose's jose build verifies ES256K (secp256k1) through
  // node:crypto; the top-level jose v6 build is WebCrypto-only and cannot.
  const key = await JoseKey.fromJWK(jwk as Record<string, unknown>)
  const { payload, protectedHeader } = await key.verifyJwt(
    token as `${string}.${string}.${string}`,
    { typ }
  )
  if (protectedHeader.alg !== alg) throw new Error('Unexpected JWT alg')
  return payload as JWTPayload
}
