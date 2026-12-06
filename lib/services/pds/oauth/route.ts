import type { NextRequest } from 'next/server'

import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { getPdsDomainForRequest } from '@/lib/services/pds'
import { consumePdsOAuthRateLimit } from '@/lib/services/pds/rateLimit'

import { getDpopNonce } from './dpop'
import { PdsOAuthError } from './errors'
import { getPdsOAuthIssuer, isPdsOAuthEnabled } from './gate'
import {
  oauthErrorResponse,
  oauthJsonResponse,
  oauthNotFoundResponse,
  oauthNotImplementedResponse
} from './http'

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
 * `DPoP-Nonce`. A `PdsOAuthError` becomes the RFC 6749 error answer.
 */
export const withPdsOAuthRoute = (
  path: string,
  handler: (context: PdsOAuthRouteContext) => Promise<Response>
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
        pdsDomain.domain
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
    const params =
      req.method === 'GET'
        ? req.nextUrl.searchParams
        : new URLSearchParams(await req.text())
    try {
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
      throw error
    }
  }
}
