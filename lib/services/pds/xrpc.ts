import { Readable } from 'node:stream'

import type { RateLimitConsumeResult } from '@/lib/database/domains/rateLimit/types'
import { HOST_HEADER_NAMES } from '@/lib/utils/host'
import { getStrictTransportSecurityHeader } from '@/lib/utils/http-headers/hsts'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { PdsError } from './errors'

export const XRPC_CORS_ALLOW_METHODS = 'GET, POST, HEAD, OPTIONS'
// What a preflight that names no request headers is allowed; one that names
// some gets those back (`getPreflightAllowHeaders`).
export const XRPC_CORS_ALLOW_HEADERS =
  'authorization, content-type, atproto-accept-labelers, atproto-proxy, dpop'
export const XRPC_CORS_EXPOSE_HEADERS =
  'content-type, content-length, content-disposition, retry-after, atproto-content-labelers, ratelimit-limit, ratelimit-remaining, ratelimit-reset, ratelimit-policy, dpop-nonce, www-authenticate'

export const XRPC_CAR_CONTENT_TYPE = 'application/vnd.ipld.car'
export const XRPC_BLOB_CSP = "default-src 'none'; sandbox"

const formatVaryHeaderName = (name: string): string =>
  name
    .split('-')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join('-')

// Exact host headers `getPdsRequestHost` reads, so caches never cross PDS and
// non-PDS hostnames.
export const XRPC_VARY_HEADER = [...HOST_HEADER_NAMES]
  .reverse()
  .map(formatVaryHeaderName)
  .join(', ')

// Raster image types safe to render inline alongside nosniff + sandbox CSP.
// SVG and all non-image types are delivered as `application/octet-stream` with
// `Content-Disposition: attachment`.
export const SAFE_INLINE_PDS_BLOB_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif'
])

export const getSafePdsBlobContentHeaders = (
  mimeType: string
): { contentType: string; contentDisposition?: 'attachment' } => {
  const sanitized = mimeType.replace(/[\r\n]+/g, '').trim()
  const baseMime = sanitized.split(';')[0]?.trim().toLowerCase() ?? ''
  if (SAFE_INLINE_PDS_BLOB_MIME_TYPES.has(baseMime)) {
    return { contentType: baseMime }
  }
  return {
    contentType: 'application/octet-stream',
    contentDisposition: 'attachment'
  }
}

// One entry of a header-name list: an RFC 9110 `token` (the only shape a
// header name has) between optional whitespace, which is only SP and HTAB
// (`trim()` would also strip U+00A0 and pass a malformed list). Anchored at
// both ends so a long run of spaces is scanned once, not once per space.
const HEADER_LIST_ENTRY_PATTERN = /^[ \t]*([!#$%&'*+.^_`|~0-9A-Za-z-]+)[ \t]*$/
const EMPTY_LIST_ENTRY_PATTERN = /^[ \t]*$/

/**
 * `Access-Control-Allow-Headers` for a preflight: the header names it asks for
 * in `Access-Control-Request-Headers`, which is what the reference PDS's
 * `cors()` answers. A fixed list cannot keep up: Bluesky's web app sends
 * headers of its own (`x-atproto-session-id`, `x-atproto-bsky-topics`, …) and
 * adds more over time, and one name missing here fails every call it makes.
 * No answer allows credentials, so a request that needs this preflight never
 * carries the browser's cookies, and a client outside a browser sends any
 * header it likes anyway. A value that is not a list of header names gets
 * `XRPC_CORS_ALLOW_HEADERS`.
 */
const getPreflightAllowHeaders = (requestHeaders: Headers): string => {
  const names = (requestHeaders.get('access-control-request-headers') ?? '')
    .split(',')
    .filter((entry) => !EMPTY_LIST_ENTRY_PATTERN.test(entry))
    .map((entry) => HEADER_LIST_ENTRY_PATTERN.exec(entry)?.[1])
  return names.length > 0 && names.every((name) => name !== undefined)
    ? names.join(', ')
    : XRPC_CORS_ALLOW_HEADERS
}

const baseCorsHeaders = (): Headers =>
  new Headers([
    ['Access-Control-Allow-Origin', '*'],
    ['Access-Control-Expose-Headers', XRPC_CORS_EXPOSE_HEADERS],
    ['X-Content-Type-Options', 'nosniff'],
    ['Cache-Control', 'no-store'],
    ['Vary', XRPC_VARY_HEADER]
  ])

const mergeHeaders = (target: Headers, extra?: HeadersInit): Headers => {
  if (!extra) return target
  const extraHeaders = new Headers(extra)
  extraHeaders.forEach((value, key) => {
    target.set(key, value)
  })
  return target
}

/**
 * Adds `Strict-Transport-Security` on HTTPS responses (reusing the proxy's
 * helper so plain HTTP and local hosts never receive HSTS).
 */
export const withXrpcHsts = (
  response: Response,
  request: { nextUrl: { protocol: string; hostname: string } }
): Response => {
  const hsts = getStrictTransportSecurityHeader(request)
  if (hsts && !response.headers.has(hsts.key)) {
    response.headers.set(hsts.key, hsts.value)
  }
  return response
}

/**
 * Plain 404 used when PDS is disabled or a request arrives on a non-PDS host.
 * Emits no PDS-specific CORS headers so the host reveals nothing about PDS.
 */
export const xrpcNotFoundResponse = (isHead = false): Response => {
  const body = JSON.stringify({ error: 'Not Found' })
  const headers = new Headers([
    ['Content-Type', 'application/json; charset=utf-8'],
    ['X-Content-Type-Options', 'nosniff'],
    ['Cache-Control', 'no-store'],
    ['Vary', XRPC_VARY_HEADER]
  ])
  if (isHead) {
    headers.set('Content-Length', String(Buffer.byteLength(body, 'utf8')))
    return new Response(null, { status: 404, headers })
  }
  return new Response(body, { status: 404, headers })
}

/**
 * The answer to a CORS preflight. `requestHeaders` are the preflight's own:
 * the request headers it asks for are the ones allowed, so the answer varies
 * on `Access-Control-Request-Headers` too.
 */
export const xrpcOptionsResponse = (
  requestHeaders: Headers,
  allowMethods: string = XRPC_CORS_ALLOW_METHODS
): Response =>
  new Response(null, {
    status: 204,
    headers: new Headers([
      ['Access-Control-Allow-Origin', '*'],
      ['Access-Control-Allow-Methods', allowMethods],
      [
        'Access-Control-Allow-Headers',
        getPreflightAllowHeaders(requestHeaders)
      ],
      ['Access-Control-Expose-Headers', XRPC_CORS_EXPOSE_HEADERS],
      ['Access-Control-Max-Age', '86400'],
      ['Cache-Control', 'no-store'],
      ['Vary', `${XRPC_VARY_HEADER}, Access-Control-Request-Headers`]
    ])
  })

export const xrpcJsonResponse = (
  data: unknown,
  {
    status = 200,
    isHead = false,
    headers: extraHeaders
  }: { status?: number; isHead?: boolean; headers?: HeadersInit } = {}
): Response => {
  const body = JSON.stringify(data)
  const headers = mergeHeaders(baseCorsHeaders(), extraHeaders)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  if (isHead) {
    headers.set('Content-Length', String(Buffer.byteLength(body, 'utf8')))
    return new Response(null, { status, headers })
  }
  return new Response(body, { status, headers })
}

/** `200` with no body: a procedure with no output (`putPreferences`). */
export const xrpcEmptyResponse = (): Response =>
  new Response(null, { status: 200, headers: baseCorsHeaders() })

const NULL_BODY_STATUSES = new Set([204, 205, 304])

/**
 * A body another service answered, passed back as is: `status`, the body, and
 * the response headers the caller chose (they override the CORS defaults).
 */
export const xrpcPassThroughResponse = ({
  status,
  body,
  headers,
  isHead = false
}: {
  status: number
  body: string
  headers: HeadersInit
  isHead?: boolean
}): Response =>
  new Response(
    // A 204, 205 or 304 may not carry a body; `new Response` throws if given one.
    isHead || body === '' || NULL_BODY_STATUSES.has(status) ? null : body,
    { status, headers: mergeHeaders(baseCorsHeaders(), headers) }
  )

export const xrpcErrorResponse = ({
  error,
  message,
  status = 400,
  isHead = false,
  headers
}: {
  error: string
  message: string
  status?: number
  isHead?: boolean
  headers?: HeadersInit
}): Response =>
  xrpcJsonResponse({ error, message }, { status, isHead, headers })

export const xrpcInvalidPathResponse = (isHead = false): Response =>
  xrpcErrorResponse({
    error: 'InvalidRequest',
    message: 'Not Found',
    status: 404,
    isHead
  })

export const xrpcMethodNotImplementedResponse = (isHead = false): Response =>
  xrpcErrorResponse({
    error: 'MethodNotImplemented',
    message: 'Method Not Implemented',
    status: 501,
    isHead
  })

export const xrpcMethodNotAllowedResponse = (
  allow: string,
  isHead = false
): Response =>
  xrpcErrorResponse({
    error: 'InvalidRequest',
    message: 'Method not allowed',
    status: 405,
    isHead,
    headers: { Allow: allow }
  })

export const xrpcRateLimitExceededResponse = (
  retryAfterSeconds: number,
  isHead = false,
  status?: XrpcRateLimitStatus
): Response =>
  xrpcErrorResponse({
    error: 'RateLimitExceeded',
    message: 'Rate limit exceeded',
    status: 429,
    isHead,
    headers: {
      'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))),
      ...(isReportableRateLimit(status) ? rateLimitHeaderRecord(status) : {})
    }
  })

/** The `RateLimit-*` headers the reference's xrpc-server limiter sets. */
export type XrpcRateLimitStatus = Pick<
  RateLimitConsumeResult,
  'limit' | 'remaining' | 'resetAt' | 'durationSeconds'
> & {
  // True only for buckets keyed to the caller; shared, anonymous-fallback,
  // domain-wide or account-wide buckets are enforced, never published.
  reportable: boolean
}

const isReportableRateLimit = (
  status: XrpcRateLimitStatus | undefined
): status is XrpcRateLimitStatus => status?.reportable === true

/** Keep the tighter of two reportable rate-limit statuses. */
export const pickTighterXrpcRateLimit = (
  current: XrpcRateLimitStatus | undefined,
  next: XrpcRateLimitStatus | undefined
): XrpcRateLimitStatus | undefined => {
  if (!isReportableRateLimit(next)) return current
  if (!isReportableRateLimit(current)) return next
  return next.remaining <= current.remaining ? next : current
}

const rateLimitHeaderRecord = (
  status: XrpcRateLimitStatus
): Record<string, string> => ({
  'RateLimit-Limit': String(status.limit),
  'RateLimit-Remaining': String(Math.max(0, status.remaining)),
  'RateLimit-Reset': String(status.resetAt),
  'RateLimit-Policy': `${status.limit};w=${status.durationSeconds}`
})

/** Keep the refusing bucket or the bucket with the fewest points left. */
export const withXrpcRateLimitHeaders = (
  response: Response,
  status: XrpcRateLimitStatus | undefined
): Response => {
  if (!isReportableRateLimit(status)) return response
  if (response.status === 429) return response
  const remaining = response.headers.get('RateLimit-Remaining')
  if (remaining !== null && Number(remaining) <= status.remaining) {
    return response
  }
  for (const [name, value] of Object.entries(rateLimitHeaderRecord(status))) {
    response.headers.set(name, value)
  }
  return response
}

const PDS_HEALTH_CACHE_TTL_MS = 2_000
let pdsHealthInFlight: Promise<boolean> | null = null
let pdsHealthCached: { ok: boolean; expiresAt: number } | null = null

/** Test helper: clears the cached `/xrpc/_health` database probe state. */
export const resetPdsHealthProbeForTests = (): void => {
  pdsHealthInFlight = null
  pdsHealthCached = null
}

/**
 * Coalesces concurrent `/xrpc/_health` database probes and caches both success
 * and failure for 2 seconds, logging at most one error per failed window.
 */
export const checkPdsHealthDatabase = async (): Promise<boolean> => {
  if (pdsHealthCached && Date.now() < pdsHealthCached.expiresAt) {
    return pdsHealthCached.ok
  }
  if (!pdsHealthInFlight) {
    pdsHealthInFlight = (async () => {
      let ok = false
      try {
        const { checkDatabaseConnection } = await import('@/lib/database')
        await checkDatabaseConnection()
        ok = true
      } catch (error) {
        logger.error({
          message: 'PDS health database check failed',
          err: toLoggableError(error)
        })
      }
      pdsHealthCached = {
        ok,
        expiresAt: Date.now() + PDS_HEALTH_CACHE_TTL_MS
      }
      return ok
    })().finally(() => {
      pdsHealthInFlight = null
    })
  }
  return pdsHealthInFlight
}

export const xrpcErrorFromThrown = (
  error: unknown,
  isHead = false
): Response => {
  if (
    error instanceof PdsError &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    return xrpcErrorResponse({
      error: error.code,
      message: error.message,
      status: error.statusCode,
      isHead
    })
  }

  logger.error({
    err: toLoggableError(error),
    message: 'Unhandled PDS XRPC error'
  })
  return xrpcErrorResponse({
    error: 'InternalServerError',
    message: 'Internal Server Error',
    status: 500,
    isHead
  })
}

const closeIterableSafely = async (
  iterable: AsyncIterable<Uint8Array>
): Promise<void> => {
  if (iterable instanceof Readable) {
    if (!iterable.destroyed) iterable.destroy()
    return
  }
  const maybeIterator = iterable as Partial<AsyncIterator<Uint8Array>>
  if (typeof maybeIterator.return === 'function') {
    await maybeIterator.return().catch(() => undefined)
  }
}

const asyncIterableToWebStream = (
  iterable: AsyncIterable<Uint8Array>
): ReadableStream<Uint8Array> => {
  let iterator: AsyncIterator<Uint8Array> | null = null
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!iterator) {
          iterator = iterable[Symbol.asyncIterator]()
        }
        const { value, done } = await iterator.next()
        if (done) {
          controller.close()
        } else {
          controller.enqueue(
            value instanceof Uint8Array ? value : new Uint8Array(value)
          )
        }
      } catch (error) {
        controller.error(error)
      }
    },
    async cancel() {
      if (iterator?.return) {
        await iterator.return().catch(() => undefined)
      } else {
        await closeIterableSafely(iterable)
      }
    }
  })
}

/** A streamed archive: a CAR, or a space repo's STAR given `contentType`. */
export const xrpcCarResponse = async (
  iterable: AsyncIterable<Uint8Array>,
  {
    isHead = false,
    contentType = XRPC_CAR_CONTENT_TYPE
  }: { isHead?: boolean; contentType?: string } = {}
): Promise<Response> => {
  const headers = baseCorsHeaders()
  headers.set('Content-Type', contentType)

  if (isHead) {
    await closeIterableSafely(iterable)
    return new Response(null, { status: 200, headers })
  }

  return new Response(asyncIterableToWebStream(iterable), {
    status: 200,
    headers
  })
}

export const xrpcBlobResponse = ({
  stream,
  mimeType,
  size,
  isHead = false
}: {
  stream: Readable
  mimeType: string
  size: number
  isHead?: boolean
}): Response => {
  try {
    const { contentType, contentDisposition } =
      getSafePdsBlobContentHeaders(mimeType)
    const headers = baseCorsHeaders()
    headers.set('Content-Type', contentType)
    headers.set('Content-Length', String(size))
    headers.set('Content-Security-Policy', XRPC_BLOB_CSP)
    if (contentDisposition) {
      headers.set('Content-Disposition', contentDisposition)
    }

    if (isHead) {
      if (!stream.destroyed) {
        stream.destroy()
      }
      return new Response(null, { status: 200, headers })
    }

    const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>
    return new Response(webStream, { status: 200, headers })
  } catch (error) {
    if (!stream.destroyed) {
      stream.destroy()
    }
    throw error
  }
}
