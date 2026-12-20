import { createHMAC } from '@better-auth/utils/hmac'
import type { NextRequest } from 'next/server'

import { getAuthSecretConfig } from '@/lib/config/authSecret'

import { AUTH_COOKIE_PREFIX, AUTH_SESSION_COOKIE_NAME } from './constants'

const SESSION_COOKIE = `${AUTH_COOKIE_PREFIX}.${AUTH_SESSION_COOKIE_NAME}`
// better-auth adds the `__Secure-` prefix when its base URL is https.
const SESSION_COOKIE_NAMES = [`__Secure-${SESSION_COOKIE}`, SESSION_COOKIE]

/**
 * The token in the request's session cookie when this server signed it, else
 * null. A signature alone does NOT prove a session: the session may have ended,
 * and better-auth signs its other cookies (the passkey challenge, which anyone
 * can ask for) with the same secret and without their name, so one of those
 * passes here under the session cookie's name.
 */
export const getSignedSessionToken = async (
  request: NextRequest
): Promise<string | null> => {
  const secret = getAuthSecretConfig()
  if (!secret) return null

  // Of two cookies with one name better-auth reads the first; `request.cookies`
  // would give the last.
  const pairs = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((pair) => pair.trim())
  for (const name of SESSION_COOKIE_NAMES) {
    const prefix = `${name}=`
    const pair = pairs.find((item) => item.startsWith(prefix))
    if (!pair) continue
    try {
      // `<token>.<base64 HMAC-SHA256 of the token>`, URL-encoded.
      const value = decodeURIComponent(pair.slice(prefix.length))
      const separator = value.lastIndexOf('.')
      if (separator < 1) continue
      const token = value.slice(0, separator)
      const signed = await createHMAC('SHA-256', 'base64').verify(
        secret,
        token,
        value.slice(separator + 1)
      )
      if (signed) return token
    } catch {
      // Not URL-encoded or not base64: not a cookie this server signed.
    }
  }
  return null
}
