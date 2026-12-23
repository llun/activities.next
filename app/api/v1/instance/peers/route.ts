import { ACTIVITIES_HOST, FORWARDED_HOST } from '@/lib/constants'
import { getDatabase } from '@/lib/database'
import { getLocalDomainScope } from '@/lib/services/domains/localScope'
import { headerHost } from '@/lib/services/guards/headerHost'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_500,
  HTTP_STATUS,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

// https://docs.joinmastodon.org/methods/instance/#peers
// Returns the list of remote domains this server has encountered (every domain
// stored on a remote actor record), excluding the local domain itself.
export const GET = traceApiRoute('getInstancePeers', async (req) => {
  const database = getDatabase()
  if (!database) {
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: ERROR_500,
      responseStatusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR
    })
  }

  const host = headerHost(req.headers)
  const peers = await database.getInstancePeers({
    localDomain: host,
    scope: await getLocalDomainScope(database, host)
  })
  return apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: peers,
    additionalHeaders: [
      ['Cache-Control', 'public, max-age=3600'],
      // The answer depends on the visited host (`headerHost`).
      ['Vary', `${ACTIVITIES_HOST}, ${FORWARDED_HOST}, Host, Origin`]
    ]
  })
})
