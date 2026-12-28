import { NextRequest } from 'next/server'

import { getBaseURL } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getAuth } from '@/lib/services/auth/auth'
import {
  BASIC_AUTH_ERROR_HEADERS,
  CLIENT_REQUEST_CORS_HEADERS as CORS_HEADERS,
  TOKEN_RESPONSE_CACHE_HEADERS,
  readClientRequest,
  toForwardedClientRequest
} from '@/lib/services/oauth/clientRequest'
import {
  oauthLogger,
  sanitizeFormBody,
  sanitizeHeaders,
  sanitizeParams
} from '@/lib/services/oauth/logging'
import {
  HTTP_STATUS,
  StatusCode,
  apiResponse,
  codeMap,
  defaultOptions
} from '@/lib/utils/response'

export const OPTIONS = defaultOptions(CORS_HEADERS)

const validatePkceTokenExchange = async (
  req: NextRequest,
  body: URLSearchParams,
  basicClientId: string | null
): Promise<Response | null> => {
  // The last value of a repeated parameter is the one better-auth reads.
  const last = (name: string) => body.getAll(name).at(-1)
  if (last('grant_type') !== 'authorization_code') return null
  if (last('code_verifier')) return null

  const clientId = basicClientId ?? last('client_id')
  if (!clientId) {
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { error: 'invalid_client' },
      responseStatusCode: HTTP_STATUS.UNAUTHORIZED
    })
  }

  try {
    const database = getDatabase()
    if (!database) throw new Error('Database not initialized')
    if (!(await database.isOAuthClientPKCERequired({ clientId }))) return null
  } catch (e) {
    oauthLogger.error(
      { endpoint: 'token', reason: 'pkce_preflight', err: e },
      'PKCE token preflight failed'
    )
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { error: 'server_error' },
      responseStatusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR
    })
  }

  return apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: {
      error: 'invalid_request',
      error_description: 'PKCE is required for this client'
    },
    responseStatusCode: HTTP_STATUS.BAD_REQUEST
  })
}

export const POST = async (req: NextRequest) => {
  const auth = getAuth()

  oauthLogger.debug(
    {
      endpoint: 'token',
      headers: sanitizeHeaders(req.headers)
    },
    'OAuth token request received'
  )

  const read = await readClientRequest(req, 'token')
  if (read.error) return read.error
  const { bodyText, params, basicAuth } = read.clientRequest

  const pkceError = await validatePkceTokenExchange(
    req,
    params,
    basicAuth.kind === 'valid' ? basicAuth.clientId : null
  )
  if (pkceError) {
    oauthLogger.warn(
      {
        endpoint: 'token',
        status: pkceError.status,
        reason: 'pkce',
        headers: sanitizeHeaders(req.headers),
        requestBody: sanitizeFormBody(bodyText)
      },
      `OAuth token request rejected with ${pkceError.status}`
    )
    return pkceError
  }

  // Rewrite the URL to better-auth's token endpoint
  const url = new URL('/api/auth/oauth2/token', getBaseURL())
  const forwarded = await toForwardedClientRequest(
    req,
    'token',
    read.clientRequest
  )
  if (forwarded.error) return forwarded.error

  const proxyReq = new Request(url.toString(), {
    method: 'POST',
    headers: forwarded.headers,
    body: forwarded.body
  })

  let response: Response
  try {
    response = await auth.handler(proxyReq)
  } catch (e) {
    oauthLogger.error(
      { endpoint: 'token', reason: 'handler_threw', err: e },
      'Token endpoint handler threw'
    )
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { error: 'server_error' },
      responseStatusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR
    })
  }

  let data: Record<string, unknown> = {}
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    try {
      data = (await response.json()) as Record<string, unknown>
    } catch {
      // Non-parseable body; data remains empty
    }
  }

  const statusCode = (
    response.status in codeMap
      ? response.status
      : response.status >= 500
        ? 500
        : 400
  ) as StatusCode

  const isBasicInvalidClient =
    basicAuth.kind === 'valid' &&
    !response.ok &&
    data.error === 'invalid_client'
  const responseStatusCode: StatusCode = isBasicInvalidClient
    ? HTTP_STATUS.UNAUTHORIZED
    : statusCode

  // Log token exchanges better-auth rejected so 400s from third-party Mastodon
  // clients can be diagnosed in production: the request the client sent (secrets
  // redacted) plus the upstream OAuth error body (e.g. invalid_grant /
  // invalid_client). The error body is non-secret OAuth metadata, but it is run
  // through sanitizeParams as defense-in-depth in case an upstream error ever
  // echoes back a sensitive field.
  if (!response.ok) {
    oauthLogger.warn(
      {
        endpoint: 'token',
        status: responseStatusCode,
        reason: 'upstream',
        headers: sanitizeHeaders(req.headers),
        requestBody: sanitizeFormBody(bodyText),
        upstreamBody: sanitizeParams(data)
      },
      `OAuth token request failed with ${responseStatusCode}`
    )
  }

  return apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: response.ok
      ? { ...data, created_at: Math.floor(Date.now() / 1000) }
      : data,
    responseStatusCode,
    additionalHeaders: isBasicInvalidClient
      ? BASIC_AUTH_ERROR_HEADERS
      : TOKEN_RESPONSE_CACHE_HEADERS
  })
}
