import {
  oauthJsonResponse,
  oauthOptionsResponse
} from '@/lib/services/pds/oauth/http'
import { withPdsOAuthRoute } from '@/lib/services/pds/oauth/route'
import { handlePdsOAuthToken } from '@/lib/services/pds/oauth/token'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

export const OPTIONS = async (): Promise<Response> =>
  oauthOptionsResponse('POST, OPTIONS')

export const POST = traceApiRoute(
  'pdsOAuthToken',
  withPdsOAuthRoute('/api/atproto-oauth/token', async (context) => {
    const result = await handlePdsOAuthToken(context)
    return oauthJsonResponse(result, { nonce: context.nonce })
  })
)
