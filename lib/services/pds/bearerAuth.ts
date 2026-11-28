import type { Database } from '@/lib/database/types'

import {
  PdsAccountDeactivatedError,
  PdsAccountNotFoundError,
  PdsAccountTakedownError,
  PdsAuthenticationRequiredError,
  PdsError,
  PdsInvalidTokenError,
  PdsSessionKeysMissingError
} from './errors'
import { verifyPdsAccessToken } from './sessions'
import { xrpcErrorFromThrown, xrpcErrorResponse } from './xrpc'

/** The token of an `Authorization: Bearer <token>` header, or null. */
export const getPdsBearerToken = (req: Request): string | null => {
  const match = req.headers.get('authorization')?.match(/^Bearer +(\S+)$/i)
  return match ? match[1] : null
}

/**
 * The session behind the request's access token, checked live (see
 * `verifyPdsAccessToken`). Throws `AuthenticationRequired` without a bearer
 * token; `pdsAuthErrorResponse` answers whatever this throws.
 */
export const requirePdsAccessAuth = async (
  database: Database,
  req: Request,
  { domain }: { domain: string }
): Promise<{ did: string; sid: string; privileged: boolean }> => {
  const token = getPdsBearerToken(req)
  if (!token) throw new PdsAuthenticationRequiredError()
  return verifyPdsAccessToken(database, token, { domain })
}

// The account errors the hosted-principal check throws, as apps act on them:
// an account that no longer exists here is a token that no longer works, and
// a blocked or turned-off account is refused with the atproto names the
// official app shows its suspended and deactivated screens for.
const toAppAuthError = (error: unknown): unknown => {
  if (error instanceof PdsAccountNotFoundError) {
    return new PdsInvalidTokenError()
  }
  if (error instanceof PdsAccountTakedownError) {
    return new PdsError('Account has been taken down', 'AccountTakedown', 401)
  }
  if (error instanceof PdsAccountDeactivatedError) {
    return new PdsError(
      'This Bluesky account is turned off or not ready. Check Settings › Other networks on the website.',
      'AccountDeactivated',
      401
    )
  }
  return error
}

/** The XRPC error answer for an authentication or session failure. */
export const pdsAuthErrorResponse = (
  error: unknown,
  isHead = false
): Response => {
  // The one 5xx a session call answers on purpose; its message names no config.
  if (error instanceof PdsSessionKeysMissingError) {
    return xrpcErrorResponse({
      error: error.code,
      message: error.message,
      status: error.statusCode,
      isHead
    })
  }
  return xrpcErrorFromThrown(toAppAuthError(error), isHead)
}
