import {
  oauthJsonResponse,
  oauthOptionsResponse
} from '@/lib/services/pds/oauth/http'
import { handlePdsOAuthPar } from '@/lib/services/pds/oauth/par'
import { withPdsOAuthRoute } from '@/lib/services/pds/oauth/route'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

export const OPTIONS = async (): Promise<Response> =>
  oauthOptionsResponse('POST, OPTIONS')

export const POST = traceApiRoute(
  'pdsOAuthPar',
  withPdsOAuthRoute(
    '/api/atproto-oauth/par',
    async (context) => {
      const result = await handlePdsOAuthPar(context)
      return oauthJsonResponse(
        { request_uri: result.requestUri, expires_in: result.expiresIn },
        { status: 201, nonce: context.nonce }
      )
    },
    { domainRateLimit: true }
  )
)
