import { ACTIVITIES_HOST, FORWARDED_HOST } from '@/lib/constants'
import { getDatabase } from '@/lib/database'
import { getPaidDomain } from '@/lib/services/domains/localScope'
import { headerHost } from '@/lib/services/guards/headerHost'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_404,
  ERROR_500,
  HTTP_STATUS,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const GET = traceApiRoute('getInstanceActivity', async (req) => {
  const database = getDatabase()
  if (!database) {
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: ERROR_500,
      responseStatusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR
    })
  }

  let data
  try {
    // The weekly buckets cover the whole server, so a paid domain has none of
    // its own; Mastodon answers 404 while this endpoint is turned off.
    if (await getPaidDomain(database, headerHost(req.headers))) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_404,
        responseStatusCode: HTTP_STATUS.NOT_FOUND
      })
    }
    data = await database.getInstanceActivity()
  } catch {
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: ERROR_500,
      responseStatusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR
    })
  }

  return apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data,
    additionalHeaders: [
      ['Cache-Control', 'public, max-age=3600'],
      // The answer depends on the visited host (`headerHost`).
      ['Vary', `${ACTIVITIES_HOST}, ${FORWARDED_HOST}, Host, Origin`]
    ]
  })
})
