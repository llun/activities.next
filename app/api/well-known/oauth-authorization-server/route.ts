import { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import { resolveAuthBaseURL } from '@/lib/services/auth/requestOrigin'
import {
  ensureServedDomainsFresh,
  getServedHostConfig
} from '@/lib/services/domains/servedDomainSnapshot'
import {
  getPdsDomainForRequest,
  withXrpcHsts,
  xrpcJsonResponse
} from '@/lib/services/pds'
import {
  getPdsOAuthIssuer,
  isPdsOAuthEnabled
} from '@/lib/services/pds/oauth/gate'
import { getPdsOAuthAuthorizationServerMetadata } from '@/lib/services/pds/oauth/metadata'
import { getOAuthAuthorizationServerMetadata } from '@/lib/services/wellknown'
import { HttpMethod } from '@/lib/utils/http-headers'
import { apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const GET = traceApiRoute(
  'oauthAuthorizationServer',
  async (req: NextRequest) => {
    // A PDS hostname with OAuth on answers the atproto metadata; every other
    // host keeps the Mastodon metadata below, unchanged.
    await ensureServedDomainsFresh()
    const pdsDomain = getPdsDomainForRequest(req.headers)
    const database = getDatabase()
    if (
      pdsDomain &&
      database &&
      (await isPdsOAuthEnabled(database, pdsDomain.domain))
    ) {
      const issuer = getPdsOAuthIssuer(pdsDomain.domain)
      if (issuer) {
        return withXrpcHsts(
          xrpcJsonResponse(getPdsOAuthAuthorizationServerMetadata(issuer)),
          req
        )
      }
    }

    // Advertise the host the request arrived on (validated against trusted
    // hosts) so a client discovering metadata on a served alias domain isn't
    // bounced to the canonical host. Matches better-auth's per-request baseURL.
    const baseURL = resolveAuthBaseURL(req.headers, getServedHostConfig())
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: getOAuthAuthorizationServerMetadata(baseURL)
    })
  }
)
