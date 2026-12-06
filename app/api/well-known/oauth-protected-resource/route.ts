import { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import {
  getPdsDomainForRequest,
  withXrpcHsts,
  xrpcJsonResponse,
  xrpcNotFoundResponse,
  xrpcOptionsResponse
} from '@/lib/services/pds'
import {
  getPdsOAuthIssuer,
  isPdsOAuthEnabled
} from '@/lib/services/pds/oauth/gate'
import { getPdsOAuthProtectedResourceMetadata } from '@/lib/services/pds/oauth/metadata'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const ALLOW_METHODS = 'GET, HEAD, OPTIONS'

const handle = async (req: NextRequest, isHead: boolean): Promise<Response> => {
  await ensureServedDomainsFresh()
  const pdsDomain = getPdsDomainForRequest(req.headers)
  const database = getDatabase()
  if (
    !pdsDomain ||
    !database ||
    !(await isPdsOAuthEnabled(database, pdsDomain.domain))
  ) {
    return withXrpcHsts(xrpcNotFoundResponse(isHead), req)
  }
  const issuer = getPdsOAuthIssuer(pdsDomain.domain)
  if (!issuer) return withXrpcHsts(xrpcNotFoundResponse(isHead), req)
  return withXrpcHsts(
    xrpcJsonResponse(getPdsOAuthProtectedResourceMetadata(issuer), { isHead }),
    req
  )
}

export const OPTIONS = async (req: NextRequest): Promise<Response> => {
  await ensureServedDomainsFresh()
  const pdsDomain = getPdsDomainForRequest(req.headers)
  const database = getDatabase()
  if (
    !pdsDomain ||
    !database ||
    !(await isPdsOAuthEnabled(database, pdsDomain.domain))
  ) {
    return withXrpcHsts(xrpcNotFoundResponse(), req)
  }
  return withXrpcHsts(xrpcOptionsResponse(req.headers, ALLOW_METHODS), req)
}

export const GET = traceApiRoute('wellKnownOAuthProtectedResource', (req) =>
  handle(req, false)
)

export const HEAD = traceApiRoute(
  'wellKnownOAuthProtectedResourceHead',
  (req) => handle(req, true)
)
