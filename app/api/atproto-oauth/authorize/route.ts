import { handlePdsOAuthAuthorize } from '@/lib/services/pds/oauth/authorize'
import {
  oauthOptionsResponse,
  oauthRedirectResponse
} from '@/lib/services/pds/oauth/http'
import { withPdsOAuthRoute } from '@/lib/services/pds/oauth/route'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

export const OPTIONS = async (): Promise<Response> =>
  oauthOptionsResponse('GET, OPTIONS')

export const GET = traceApiRoute(
  'pdsOAuthAuthorize',
  withPdsOAuthRoute('/api/atproto-oauth/authorize', async (context) => {
    const location = await handlePdsOAuthAuthorize({
      database: context.database,
      domain: context.domain,
      servedDomain: context.domain,
      clientId: context.params.get('client_id'),
      requestUri: context.params.get('request_uri')
    })
    return oauthRedirectResponse(location, { nonce: context.nonce })
  })
)
