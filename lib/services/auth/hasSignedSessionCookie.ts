import { createHMAC } from '@better-auth/utils/hmac'
import type { NextRequest } from 'next/server'

import { getAuthSecretConfig } from '@/lib/config/authSecret'

import { AUTH_COOKIE_PREFIX, AUTH_SESSION_COOKIE_NAME } from './constants'

const SESSION_COOKIE = `${AUTH_COOKIE_PREFIX}.${AUTH_SESSION_COOKIE_NAME}`
// better-auth adds the `__Secure-` prefix when its base URL is https.
const SESSION_COOKIE_NAMES = [`__Secure-${SESSION_COOKIE}`, SESSION_COOKIE]

/**
 * Whether the request carries a session cookie this server signed. proxy.ts
 * has no database, so this does not say the session is still live: never use
 * it to decide what someone may see, only to tell visitors apart cheaply.
 */
export const hasSignedSessionCookie = async (
  request: NextRequest
): Promise<boolean> => {
  const secret = getAuthSecretConfig()
  if (!secret) return false

  for (const name of SESSION_COOKIE_NAMES) {
    // `<token>.<base64 HMAC-SHA256 of the token>`, already URL-decoded.
    const value = request.cookies.get(name)?.value
    const separator = value?.lastIndexOf('.') ?? -1
    if (!value || separator < 1) continue
    try {
      if (
        await createHMAC('SHA-256', 'base64').verify(
          secret,
          value.slice(0, separator),
          value.slice(separator + 1)
        )
      ) {
        return true
      }
    } catch {
      // Not base64: not a cookie this server signed.
    }
  }
  return false
}
