import { isValidNsid } from '@atproto/syntax'
import { NextRequest } from 'next/server'

import { getPdsConfig } from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import {
  getPdsDomainForRequest,
  withXrpcHsts,
  xrpcInvalidPathResponse,
  xrpcJsonResponse,
  xrpcMethodNotAllowedResponse,
  xrpcMethodNotImplementedResponse,
  xrpcNotFoundResponse,
  xrpcOptionsResponse
} from '@/lib/services/pds'
import { withPdsDpopNonce } from '@/lib/services/pds/bearerAuth'
import {
  getPdsXrpcDispatchEntry,
  isPdsXrpcCategoryEnabled
} from '@/lib/services/pds/dispatch'
import { checkPdsHealthDatabase } from '@/lib/services/pds/xrpc'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'
import { VERSION } from '@/lib/utils/version'

export const dynamic = 'force-dynamic'

interface Params {
  nsid?: string[]
}

const getSingleNsid = (segments: string[] | undefined): string | null =>
  segments && segments.length === 1 && segments[0] ? segments[0] : null

// Every GET, HEAD and POST answer leaves through here.
const finishXrpcResponse = (response: Response, req: NextRequest): Response =>
  withXrpcHsts(withPdsDpopNonce(response, req), req)

const handleGetOrHeadInner = async (
  req: NextRequest,
  context: { params: Promise<Params> },
  isHead: boolean
): Promise<Response> => {
  const pdsDomain = getPdsDomainForRequest(req.headers)
  if (!pdsDomain) {
    return xrpcNotFoundResponse(isHead)
  }

  const { nsid: segments } = await context.params
  const nsid = getSingleNsid(segments)
  if (!nsid) {
    return xrpcInvalidPathResponse(isHead)
  }

  // The reference's basic-routes answers this outside the XRPC dispatch.
  if (nsid === '_health') {
    if (await checkPdsHealthDatabase()) {
      return xrpcJsonResponse({ version: VERSION }, { isHead })
    }
    return xrpcJsonResponse(
      { version: VERSION, error: 'Service Unavailable' },
      { status: 503, isHead }
    )
  }

  const entry = getPdsXrpcDispatchEntry('GET', nsid)
  if (
    !entry ||
    !entry.handler ||
    !(await isPdsXrpcCategoryEnabled(entry, pdsDomain, getDatabase))
  ) {
    return xrpcMethodNotImplementedResponse(isHead)
  }
  return entry.handler({ req, pdsDomain, nsid, isHead })
}

const handleGetOrHead = async (
  req: NextRequest,
  context: { params: Promise<Params> },
  forceHead = false
): Promise<Response> => {
  const isHead = forceHead || req.method === 'HEAD'
  return finishXrpcResponse(
    await handleGetOrHeadInner(req, context, isHead),
    req
  )
}

const traceAttributes = async (
  _req: NextRequest,
  context: { params: Promise<Params> }
) => {
  const { nsid: segments } = await context.params
  const nsid = getSingleNsid(segments)
  return nsid && isValidNsid(nsid) ? { nsid } : {}
}

// A Spaces query names a private space, who holds it and what is in it.
const isSpacesRequest = (req: NextRequest): boolean =>
  /^\/xrpc\/com\.atproto\.\w*space\./i.test(
    decodeURIComponent(req.nextUrl.pathname)
  )

export const OPTIONS = async (
  req: NextRequest,
  context: { params: Promise<Params> }
): Promise<Response> => {
  if (!getPdsConfig()) {
    return withXrpcHsts(xrpcNotFoundResponse(), req)
  }
  await ensureServedDomainsFresh()
  const pdsDomain = getPdsDomainForRequest(req.headers)
  if (!pdsDomain) {
    return withXrpcHsts(xrpcNotFoundResponse(), req)
  }
  const { nsid: segments } = await context.params
  if (!getSingleNsid(segments)) {
    return withXrpcHsts(xrpcInvalidPathResponse(), req)
  }
  return withXrpcHsts(xrpcOptionsResponse(req.headers), req)
}

export const GET = traceApiRoute<Params>(
  'xrpcGet',
  (req, context) => handleGetOrHead(req, context, false),
  { addAttributes: traceAttributes, isPrivateQuery: isSpacesRequest }
)

export const HEAD = traceApiRoute<Params>(
  'xrpcHead',
  (req, context) => handleGetOrHead(req, context, true),
  { addAttributes: traceAttributes, isPrivateQuery: isSpacesRequest }
)

const handlePostInner = async (
  req: NextRequest,
  context: { params: Promise<Params> }
): Promise<Response> => {
  const pdsDomain = getPdsDomainForRequest(req.headers)
  if (!pdsDomain) return xrpcNotFoundResponse()
  const { nsid: segments } = await context.params
  const nsid = getSingleNsid(segments)
  if (!nsid) return xrpcInvalidPathResponse()
  const entry = getPdsXrpcDispatchEntry('POST', nsid)
  if (!entry) {
    if (getPdsXrpcDispatchEntry('GET', nsid)?.category === 'public-read') {
      return xrpcMethodNotAllowedResponse('GET, HEAD, OPTIONS')
    }
    return xrpcMethodNotImplementedResponse()
  }
  if (
    !entry.handler ||
    !(await isPdsXrpcCategoryEnabled(entry, pdsDomain, getDatabase))
  ) {
    return xrpcMethodNotImplementedResponse()
  }
  return entry.handler({ req, pdsDomain, nsid, isHead: false })
}

export const POST = traceApiRoute<Params>(
  'xrpcPost',
  async (req, context) =>
    finishXrpcResponse(await handlePostInner(req, context), req),
  { addAttributes: traceAttributes, isPrivateQuery: isSpacesRequest }
)

const handleUnsupportedMethod = async (
  req: NextRequest,
  context: { params: Promise<Params> }
): Promise<Response> => {
  if (!getPdsConfig()) {
    return withXrpcHsts(xrpcNotFoundResponse(), req)
  }
  await ensureServedDomainsFresh()
  const pdsDomain = getPdsDomainForRequest(req.headers)
  if (!pdsDomain) {
    return withXrpcHsts(xrpcNotFoundResponse(), req)
  }
  const { nsid: segments } = await context.params
  if (!getSingleNsid(segments)) {
    return withXrpcHsts(xrpcInvalidPathResponse(), req)
  }
  return withXrpcHsts(
    xrpcMethodNotAllowedResponse('GET, POST, HEAD, OPTIONS'),
    req
  )
}

export const PUT = handleUnsupportedMethod
export const DELETE = handleUnsupportedMethod
export const PATCH = handleUnsupportedMethod
