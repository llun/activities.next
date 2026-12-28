import { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import {
  oauthLogger,
  sanitizeFormBody,
  sanitizeHeaders
} from '@/lib/services/oauth/logging'
import { HttpMethod } from '@/lib/utils/http-headers'
import { HTTP_STATUS, apiResponse } from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'

// What the token and revocation endpoints share: both are back-channel calls a
// client signs with its own credentials, both advertise `client_secret_basic`
// beside `client_secret_post`, and both hand the request on to better-auth.

export const CLIENT_REQUEST_CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.POST
]
const MAX_TOKEN_REQUEST_BODY_BYTES = 64 * 1024
const FORM_URLENCODED_MEDIA_TYPE = 'application/x-www-form-urlencoded'
const MULTIPART_FORM_MEDIA_TYPE = 'multipart/form-data'
const JSON_MEDIA_TYPE = 'application/json'
// Native Mastodon clients are inconsistent about how they encode the token
// request: Ivory posts `multipart/form-data`, others post JSON, the spec default
// is `application/x-www-form-urlencoded`. Accept all three and normalize the
// non-urlencoded ones to urlencoded before forwarding, since better-auth's token
// handler only parses urlencoded/JSON — not multipart boundaries.
const ACCEPTED_TOKEN_MEDIA_TYPES = new Set([
  FORM_URLENCODED_MEDIA_TYPE,
  MULTIPART_FORM_MEDIA_TYPE,
  JSON_MEDIA_TYPE
])
// `cookie` is stripped so a forwarded browser session cookie does not trigger
// better-auth's cookie-gated CSRF origin check on the token back-channel. Native
// OAuth clients (e.g. the Mastodon iOS app) send no Origin header, so leaving the
// cookie in place makes better-auth reject the request with MISSING_OR_NULL_ORIGIN.
// The token endpoint is authenticated by client credentials / PKCE, not cookies.
const TOKEN_PROXY_EXCLUDED_HEADERS = ['content-length', 'host', 'cookie']
const BASIC_SCHEME_PATTERN = /^basic(?:\s|$)/i
const BASIC_CREDENTIALS_PATTERN = /^basic +([A-Za-z0-9+/_-]+={0,2})$/i
const BASIC_AUTH_CHALLENGE = 'Basic realm="oauth"'

// RFC 6749 §5.1: a response carrying tokens MUST forbid caching. The body is
// rebuilt through apiResponse below, which drops better-auth's own headers, so
// they are set here again.
export const TOKEN_RESPONSE_CACHE_HEADERS: [string, string][] = [
  ['Cache-Control', 'no-store'],
  ['Pragma', 'no-cache']
]
// RFC 6749 §5.2: a 401 for HTTP Basic auth MUST include WWW-Authenticate.
export const BASIC_AUTH_ERROR_HEADERS: [string, string][] = [
  ...TOKEN_RESPONSE_CACHE_HEADERS,
  ['WWW-Authenticate', BASIC_AUTH_CHALLENGE],
  ['Access-Control-Expose-Headers', 'WWW-Authenticate']
]

type ClientEndpoint = 'token' | 'revoke'

type ParsedBasicAuthorization =
  | { kind: 'absent' }
  | { kind: 'invalid' }
  | { kind: 'valid'; clientId: string; clientSecret: string }

const normalizeBase64Credentials = (credentials: string): string | null => {
  const paddingLength = credentials.length % 4
  if (paddingLength === 0) return credentials
  if (credentials.includes('=') || paddingLength === 1) return null

  return `${credentials}${'='.repeat(4 - paddingLength)}`
}

// RFC 6749 §2.3.1: client_id and client_secret are application/x-www-form-urlencoded
// before base64 ('+' is space, %XX is UTF-8); decodeURIComponent rejects bad escapes.
const decodeFormUrlComponent = (value: string): string =>
  decodeURIComponent(value.replace(/\+/g, ' '))

const parseBasicAuthorization = (
  authorization: string | null
): ParsedBasicAuthorization => {
  const trimmed = authorization?.trim()
  if (!trimmed || !BASIC_SCHEME_PATTERN.test(trimmed)) {
    return { kind: 'absent' }
  }

  const credentials = trimmed.match(BASIC_CREDENTIALS_PATTERN)?.[1]
  if (!credentials) return { kind: 'invalid' }

  const normalizedCredentials = normalizeBase64Credentials(credentials)
  if (!normalizedCredentials) return { kind: 'invalid' }

  try {
    const bytes = Buffer.from(normalizedCredentials, 'base64')
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const delimiterIndex = decoded.indexOf(':')
    if (delimiterIndex < 0) return { kind: 'invalid' }

    // A raw `&` is not form-urlencoded, and better-auth would cut the value
    // there: the two would check different clients.
    if (decoded.includes('&')) return { kind: 'invalid' }

    const rawClientId = decoded.slice(0, delimiterIndex)
    const rawClientSecret = decoded.slice(delimiterIndex + 1)
    if (!rawClientId || !rawClientSecret) return { kind: 'invalid' }

    const clientId = decodeFormUrlComponent(rawClientId)
    const clientSecret = decodeFormUrlComponent(rawClientSecret)
    if (!clientId || !clientSecret) return { kind: 'invalid' }

    return { kind: 'valid', clientId, clientSecret }
  } catch {
    return { kind: 'invalid' }
  }
}

// RFC 6749 §2.3: a request using Basic auth must not carry another client auth
// method in the body, repeat client_id/client_secret, or send a mismatched client_id.
const validateBasicBodyParameters = (
  req: NextRequest,
  params: URLSearchParams,
  basicClientId: string
): Response | null => {
  // RFC 6749 §3.2: a parameter sent without a value counts as omitted.
  const sent = (name: string) => params.getAll(name).filter(Boolean)
  if (
    sent('client_secret').length > 0 ||
    sent('client_assertion').length > 0 ||
    sent('client_assertion_type').length > 0
  ) {
    return apiResponse({
      req,
      allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
      data: {
        error: 'invalid_request',
        error_description:
          'A request must use only one client authentication method'
      },
      responseStatusCode: HTTP_STATUS.BAD_REQUEST,
      additionalHeaders: TOKEN_RESPONSE_CACHE_HEADERS
    })
  }

  const bodyClientIds = sent('client_id')
  if (bodyClientIds.length > 1) {
    return apiResponse({
      req,
      allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
      data: {
        error: 'invalid_request',
        error_description: 'client_id must not be repeated'
      },
      responseStatusCode: HTTP_STATUS.BAD_REQUEST,
      additionalHeaders: TOKEN_RESPONSE_CACHE_HEADERS
    })
  }
  if (bodyClientIds.length === 1 && bodyClientIds[0] !== basicClientId) {
    return apiResponse({
      req,
      allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
      data: {
        error: 'invalid_request',
        error_description: 'client_id does not match Authorization header'
      },
      responseStatusCode: HTTP_STATUS.BAD_REQUEST,
      additionalHeaders: TOKEN_RESPONSE_CACHE_HEADERS
    })
  }
  return null
}

class TokenRequestBodyTooLargeError extends Error {}
class TokenRequestBodyUnreadableError extends Error {}

const appendTokenRequestBodyChunk = (
  chunks: Uint8Array[],
  size: number,
  value: unknown
): number => {
  const chunk = toBodyChunk(value)
  const nextSize = size + chunk.byteLength
  if (nextSize > MAX_TOKEN_REQUEST_BODY_BYTES) {
    throw new TokenRequestBodyTooLargeError()
  }
  chunks.push(chunk)
  return nextSize
}

const toBodyChunk = (value: unknown): Uint8Array => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new TokenRequestBodyUnreadableError()
    }
    return Uint8Array.of(value)
  }
  if (typeof value === 'string') return Buffer.from(value)
  throw new TokenRequestBodyUnreadableError()
}

const getAsyncIterableBody = (
  body: ReadableStream<Uint8Array>
): AsyncIterable<Uint8Array> | null => {
  const asyncIterable = body as ReadableStream<Uint8Array> &
    AsyncIterable<Uint8Array>
  if (typeof asyncIterable[Symbol.asyncIterator] === 'function') {
    return asyncIterable
  }

  const valuesBody = body as ReadableStream<Uint8Array> & {
    values?: () => AsyncIterable<Uint8Array>
  }
  return typeof valuesBody.values === 'function' ? valuesBody.values() : null
}

const readTokenRequestBodyWithLimit = async (
  req: NextRequest
): Promise<string> => {
  const body = req.body
  if (!body) return ''
  const chunks: Uint8Array[] = []
  let size = 0

  if (typeof body.getReader === 'function') {
    const reader = body.getReader()

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size = appendTokenRequestBodyChunk(chunks, size, value)
    }
  } else {
    const asyncIterableBody = getAsyncIterableBody(body)
    if (!asyncIterableBody) throw new TokenRequestBodyUnreadableError()

    for await (const value of asyncIterableBody) {
      size = appendTokenRequestBodyChunk(chunks, size, value)
    }
  }

  return Buffer.concat(chunks).toString('utf8')
}

// OAuth token parameters are flat string fields, so flatten any JSON body into
// urlencoded params and drop non-primitive values. A body that parses to a
// non-object (null, array, string, number) is not a valid token request, so it
// is rejected rather than silently forwarded as an empty urlencoded body.
const jsonBodyToParams = (parsed: unknown): URLSearchParams => {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TokenRequestBodyUnreadableError()
  }
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(parsed)) {
    if (value === null || value === undefined || typeof value === 'object') {
      continue
    }
    params.set(key, String(value))
  }
  return params
}

const parseMultipartBoundary = (rawContentType: string): string | null => {
  const match = rawContentType.match(/;\s*boundary=(?:"([^"]+)"|([^;]+))/i)
  const boundary = (match?.[1] ?? match?.[2])?.trim()
  return boundary || null
}

// Minimal multipart/form-data parser for the simple named text fields an OAuth
// token request carries. The platform `Response.formData()` parser is not used
// because it is unavailable in the test runtime; token bodies never contain file
// parts, so those (Content-Disposition with a `filename`) are skipped.
const multipartBodyToParams = (
  rawContentType: string,
  bodyText: string
): URLSearchParams => {
  const boundary = parseMultipartBoundary(rawContentType)
  if (!boundary) throw new TokenRequestBodyUnreadableError()

  const delimiter = `--${boundary}`
  // A body that never contains its declared boundary is malformed; reject it
  // rather than forwarding an empty (and silently wrong) urlencoded body.
  if (!bodyText.includes(delimiter)) {
    throw new TokenRequestBodyUnreadableError()
  }

  // Be lenient about line endings: multipart is CRLF per RFC 2046, but some
  // clients, proxies, and test harnesses emit LF. Normalize to LF before
  // splitting so both are parsed identically.
  const normalizedBody = bodyText.replace(/\r\n/g, '\n')

  const params = new URLSearchParams()
  for (const rawSegment of normalizedBody.split(delimiter)) {
    const segment = rawSegment.startsWith('\n')
      ? rawSegment.slice(1)
      : rawSegment
    const headerEnd = segment.indexOf('\n\n')
    if (headerEnd < 0) continue

    const disposition = segment
      .slice(0, headerEnd)
      .split('\n')
      .find((line) => line.toLowerCase().startsWith('content-disposition:'))
    if (!disposition || /;\s*filename=/i.test(disposition)) continue

    const name = disposition.match(/;\s*name="?([^";]+)"?/i)?.[1]
    if (!name) continue

    const value = segment.slice(headerEnd + 2)
    params.append(name, value.endsWith('\n') ? value.slice(0, -1) : value)
  }
  return params
}

// Normalize a token request body to urlencoded params. urlencoded bodies are
// forwarded verbatim (the production-proven path); multipart/JSON bodies are
// re-serialized to urlencoded and signal a content-type override for the proxy.
// Malformed JSON / multipart bodies raise TokenRequestBodyUnreadableError so the
// caller maps them to the existing 400.
const normalizeTokenRequestBody = (
  mediaType: string,
  rawContentType: string,
  bodyText: string
): {
  params: URLSearchParams
  forwardBodyText: string
  forwardContentType: string | null
} => {
  if (mediaType === FORM_URLENCODED_MEDIA_TYPE) {
    return {
      params: new URLSearchParams(bodyText),
      forwardBodyText: bodyText,
      forwardContentType: null
    }
  }

  try {
    const params =
      mediaType === JSON_MEDIA_TYPE
        ? jsonBodyToParams(JSON.parse(bodyText))
        : multipartBodyToParams(rawContentType, bodyText)
    return {
      params,
      forwardBodyText: params.toString(),
      forwardContentType: FORM_URLENCODED_MEDIA_TYPE
    }
  } catch (error) {
    if (error instanceof TokenRequestBodyUnreadableError) throw error
    throw new TokenRequestBodyUnreadableError()
  }
}

const getTokenProxyHeaders = (headers: Headers): Headers => {
  const proxyHeaders = new Headers(headers)
  for (const header of TOKEN_PROXY_EXCLUDED_HEADERS) {
    proxyHeaders.delete(header)
  }
  return proxyHeaders
}

const getTokenRequestBody = async (
  req: NextRequest,
  endpoint: ClientEndpoint
): Promise<
  | { error: Response }
  | {
      error: null
      bodyText: string
      params: URLSearchParams
      forwardContentType: string | null
    }
> => {
  const contentLength = Number(req.headers.get('content-length') ?? 0)
  if (contentLength > MAX_TOKEN_REQUEST_BODY_BYTES) {
    return {
      error: apiResponse({
        req,
        allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
        data: {
          error: 'invalid_request',
          error_description: 'Request body is too large'
        },
        responseStatusCode: HTTP_STATUS.PAYLOAD_TOO_LARGE
      })
    }
  }

  const rawContentType = req.headers.get('content-type') ?? ''
  const mediaType = rawContentType.split(';')[0].trim().toLowerCase()

  if (!ACCEPTED_TOKEN_MEDIA_TYPES.has(mediaType)) {
    return {
      error: apiResponse({
        req,
        allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
        data: {
          error: 'invalid_request',
          error_description: `${endpoint === 'token' ? 'Token' : 'Revocation'} requests must use application/x-www-form-urlencoded, multipart/form-data, or application/json`
        },
        responseStatusCode: HTTP_STATUS.BAD_REQUEST
      })
    }
  }

  try {
    const bodyText = await readTokenRequestBodyWithLimit(req)
    const { params, forwardBodyText, forwardContentType } =
      normalizeTokenRequestBody(mediaType, rawContentType, bodyText)
    return {
      bodyText: forwardBodyText,
      params,
      forwardContentType,
      error: null
    }
  } catch (error) {
    if (error instanceof TokenRequestBodyUnreadableError) {
      return {
        error: apiResponse({
          req,
          allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
          data: {
            error: 'invalid_request',
            error_description: 'Unable to read request body'
          },
          responseStatusCode: HTTP_STATUS.BAD_REQUEST
        })
      }
    }

    if (!(error instanceof TokenRequestBodyTooLargeError)) throw error
    return {
      error: apiResponse({
        req,
        allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
        data: {
          error: 'invalid_request',
          error_description: 'Request body is too large'
        },
        responseStatusCode: HTTP_STATUS.PAYLOAD_TOO_LARGE
      })
    }
  }
}

type ClientRequest = {
  bodyText: string
  params: URLSearchParams
  basicAuth: ParsedBasicAuthorization
  headers: Headers
}

const rejectClientRequest = (
  req: NextRequest,
  endpoint: ClientEndpoint,
  reason: string,
  response: Response,
  bodyText?: string
): { error: Response } => {
  oauthLogger.warn(
    {
      endpoint,
      status: response.status,
      reason,
      headers: sanitizeHeaders(req.headers),
      ...(bodyText === undefined
        ? {}
        : { requestBody: sanitizeFormBody(bodyText) })
    },
    `OAuth ${endpoint} request rejected with ${response.status}`
  )
  return { error: response }
}

// Reads the body whatever its encoding and checks a Basic header against it.
// The proxy's own 4xx answers come back as `error` and never reach better-auth.
export const readClientRequest = async (
  req: NextRequest,
  endpoint: ClientEndpoint
): Promise<
  { error: Response } | { error: null; clientRequest: ClientRequest }
> => {
  const body = await getTokenRequestBody(req, endpoint)
  if (body.error) {
    return rejectClientRequest(req, endpoint, 'request_body', body.error)
  }
  const { bodyText, params, forwardContentType } = body

  const basicAuth = parseBasicAuthorization(req.headers.get('authorization'))
  if (basicAuth.kind === 'invalid') {
    return rejectClientRequest(
      req,
      endpoint,
      'basic_auth_format',
      apiResponse({
        req,
        allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
        data: {
          error: 'invalid_client',
          error_description: 'Invalid Basic authorization header'
        },
        responseStatusCode: HTTP_STATUS.UNAUTHORIZED,
        additionalHeaders: BASIC_AUTH_ERROR_HEADERS
      }),
      bodyText
    )
  }
  if (basicAuth.kind === 'valid') {
    const conflict = validateBasicBodyParameters(
      req,
      params,
      basicAuth.clientId
    )
    if (conflict) {
      return rejectClientRequest(
        req,
        endpoint,
        'basic_auth_conflict',
        conflict,
        bodyText
      )
    }
  }

  const headers = getTokenProxyHeaders(req.headers)
  // multipart/JSON bodies were normalized to urlencoded; override the forwarded
  // content-type to match so better-auth parses the body it actually receives.
  if (forwardContentType) headers.set('content-type', forwardContentType)
  return {
    error: null,
    clientRequest: { bodyText, params, basicAuth, headers }
  }
}

// Clients registered via /api/v1/apps use client_secret_post while discovery
// advertises client_secret_basic; translate valid Basic requests to match
// client_secret_post and leave every other registration (basic, null, none,
// unknown) on Basic so better-auth enforces its own verification and refusal.
export const toForwardedClientRequest = async (
  req: NextRequest,
  endpoint: ClientEndpoint,
  { bodyText, params, basicAuth, headers }: ClientRequest
): Promise<
  { error: Response } | { error: null; headers: Headers; body: string }
> => {
  if (basicAuth.kind !== 'valid') {
    return { error: null, headers, body: bodyText }
  }

  let registeredAuthMethod: string | null | undefined
  try {
    const database = getDatabase()
    if (!database) throw new Error('Database not initialized')
    registeredAuthMethod = await database.getOAuthClientTokenEndpointAuthMethod(
      {
        clientId: basicAuth.clientId
      }
    )
  } catch (e) {
    oauthLogger.error(
      { endpoint, reason: 'client_auth_method', err: toLoggableError(e) },
      'OAuth client auth method lookup failed'
    )
    return {
      error: apiResponse({
        req,
        allowedMethods: CLIENT_REQUEST_CORS_HEADERS,
        data: { error: 'server_error' },
        responseStatusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR,
        additionalHeaders: TOKEN_RESPONSE_CACHE_HEADERS
      })
    }
  }
  if (registeredAuthMethod !== 'client_secret_post') {
    return { error: null, headers, body: bodyText }
  }

  const forwardParams = new URLSearchParams(params)
  forwardParams.set('client_id', basicAuth.clientId)
  forwardParams.set('client_secret', basicAuth.clientSecret)
  const forwardHeaders = new Headers(headers)
  forwardHeaders.set('content-type', FORM_URLENCODED_MEDIA_TYPE)
  forwardHeaders.delete('authorization')
  return {
    error: null,
    headers: forwardHeaders,
    body: forwardParams.toString()
  }
}
