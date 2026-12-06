import { type JWK, type JWTPayload, importJWK, jwtVerify } from 'jose'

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
  const key = await importJWK(jwk, alg)
  const { payload } = await jwtVerify(token, key, {
    typ,
    algorithms: [alg]
  })
  return payload
}
