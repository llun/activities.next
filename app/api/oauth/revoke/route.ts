import { NextRequest } from 'next/server'

import { getBaseURL } from '@/lib/config'
import { getAuth } from '@/lib/services/auth/auth'
import {
  BASIC_AUTH_ERROR_HEADERS,
  CLIENT_REQUEST_CORS_HEADERS as CORS_HEADERS,
  readClientRequest,
  toForwardedClientRequest
} from '@/lib/services/oauth/clientRequest'
import { logger } from '@/lib/utils/logger'
import {
  StatusCode,
  apiResponse,
  codeMap,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const POST = traceApiRoute('revokeToken', async (req: NextRequest) => {
  const auth = getAuth()

  const read = await readClientRequest(req, 'revoke')
  if (read.error) return read.error
  const forwarded = await toForwardedClientRequest(
    req,
    'revoke',
    read.clientRequest
  )
  if (forwarded.error) return forwarded.error

  // Rewrite the URL to better-auth's revoke endpoint
  const url = new URL('/api/auth/oauth2/revoke', getBaseURL())
  const proxyReq = new Request(url.toString(), {
    method: 'POST',
    headers: forwarded.headers,
    body: forwarded.body
  })

  try {
    const revokeResponse = await auth.handler(proxyReq)
    if (!revokeResponse.ok) {
      if (revokeResponse.status >= 500) {
        logger.error({
          message: 'Token revocation failed',
          status: revokeResponse.status
        })
      }
      // RFC 7009 §2.2 + RFC 6749 §5.2: propagate 4xx (e.g. 401 for
      // invalid client credentials, 400 for malformed requests) and 5xx.
      const errData = await revokeResponse.json().catch(() => ({}))
      const status = revokeResponse.status
      const mappedStatus: StatusCode =
        status in codeMap ? (status as StatusCode) : status >= 500 ? 500 : 400
      // RFC 6749 §5.2: credentials refused from a Basic header are a 401 that
      // names the scheme; better-auth answers 400 for the translated ones.
      const isBasicInvalidClient =
        read.clientRequest.basicAuth.kind === 'valid' &&
        errData.error === 'invalid_client'
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: errData,
        ...(isBasicInvalidClient
          ? {
              responseStatusCode: 401,
              additionalHeaders: BASIC_AUTH_ERROR_HEADERS
            }
          : { responseStatusCode: mappedStatus })
      })
    }
  } catch (e) {
    logger.error({ message: 'Token revocation threw', error: e })
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: codeMap[500],
      responseStatusCode: 500
    })
  }

  return apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: {}
  })
})
