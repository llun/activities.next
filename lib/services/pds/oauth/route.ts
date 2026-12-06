import type { NextRequest } from 'next/server'

import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { getPdsDomainForRequest } from '@/lib/services/pds'
import { consumePdsOAuthRateLimit } from '@/lib/services/pds/rateLimit'
import {
  isRequestBodyTooLargeError,
  readRequestTextWithLimit
} from '@/lib/utils/boundedRequestBody'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { getDpopNonce } from './dpop'
import { PdsOAuthError } from './errors'
import { getPdsOAuthIssuer, isPdsOAuthEnabled } from './gate'
import {
  oauthErrorResponse,
  oauthJsonResponse,
  oauthNotFoundResponse,
  oauthNotImplementedResponse
} from './http'

// The largest form body an OAuth endpoint accepts; real ones are a few hundred
// bytes.
const OAUTH_BODY_MAX_BYTES = 64 * 1024

export type PdsOAuthRouteContext = {
  req: NextRequest
  database: Database
  domain: string
  issuer: string
  params: URLSearchParams
  dpopProof: string | null
  method: string
  url: string
  nonce: string
}

/**
 * Runs an OAuth protocol endpoint on a PDS hostname: 404 when the request is
 * not for a PDS host, 501 when OAuth is off for it, otherwise the handler with
 * the request's parameters (query for GET, form body for POST) and a fresh
 * `DPoP-Nonce`. A `PdsOAuthError` becomes the RFC 6749 error answer; anything
 * else is logged and answered as `server_error`.
 *
 * `domainRateLimit` spends the domain-wide bucket, which only PAR does: token
 * refreshes and revocations must not drain it.
 */
export const withPdsOAuthRoute = (
  path: string,
  handler: (context: PdsOAuthRouteContext) => Promise<Response>,
  { domainRateLimit = false }: { domainRateLimit?: boolean } = {}
) => {
  return async (req: NextRequest): Promise<Response> => {
    await ensureServedDomainsFresh()
    const pdsDomain = getPdsDomainForRequest(req.headers)
    const database = getDatabase()
    if (!pdsDomain || !database) return oauthNotFoundResponse()
    if (!(await isPdsOAuthEnabled(database, pdsDomain.domain))) {
      return oauthNotImplementedResponse()
    }
    const keys = getPdsSessionKeys()
    const issuer = getPdsOAuthIssuer(pdsDomain.domain)
    if (!keys || !issuer) return oauthNotImplementedResponse()

    const nonce = getDpopNonce(keys)
    // PAR, token and revoke are POSTs; the authorize redirect is a GET.
    if (req.method === 'POST') {
      const limit = await consumePdsOAuthRateLimit(
        database,
        req,
        pdsDomain.domain,
        { domainWide: domainRateLimit }
      )
      if (!limit.allowed) {
        return oauthJsonResponse(
          {
            error: 'too_many_requests',
            error_description: 'Rate limit exceeded'
          },
          {
            status: 429,
            nonce,
            headers: {
              'Retry-After': String(
                Math.max(1, Math.ceil(limit.retryAfterSeconds))
              )
            }
          }
        )
      }
    }

    // The body read runs inside the try: a failed read other than too large
    // is a JSON server_error with the CORS and DPoP-Nonce headers.
    try {
      let params: URLSearchParams
      if (req.method === 'GET') {
        params = req.nextUrl.searchParams
      } else {
        const contentType = req.headers.get('content-type') ?? ''
        if (
          !contentType
            .toLowerCase()
            .startsWith('application/x-www-form-urlencoded')
        ) {
          return oauthJsonResponse(
            {
              error: 'invalid_request',
              error_description:
                'Content-Type must be application/x-www-form-urlencoded'
            },
            { status: 400, nonce }
          )
        }
        params = new URLSearchParams(
          await readRequestTextWithLimit(req, OAUTH_BODY_MAX_BYTES)
        )
      }

      return await handler({
        req,
        database,
        domain: pdsDomain.domain,
        issuer,
        params,
        dpopProof: req.headers.get('dpop'),
        method: req.method,
        url: `${issuer}${path}`,
        nonce
      })
    } catch (error) {
      if (error instanceof PdsOAuthError) {
        return oauthErrorResponse(error, { nonce })
      }
      if (isRequestBodyTooLargeError(error)) {
        return oauthJsonResponse(
          {
            error: 'invalid_request',
            error_description: 'Request body is too large'
          },
          { status: 413, nonce }
        )
      }
      logger.error({
        message: 'atproto OAuth endpoint failed',
        path,
        err: toLoggableError(error)
      })
      return oauthJsonResponse(
        { error: 'server_error', error_description: 'Something went wrong' },
        { status: 500, nonce }
      )
    }
  }
}
