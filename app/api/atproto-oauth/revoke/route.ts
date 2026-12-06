import {
  oauthJsonResponse,
  oauthOptionsResponse
} from '@/lib/services/pds/oauth/http'
import { handlePdsOAuthRevoke } from '@/lib/services/pds/oauth/revoke'
import { withPdsOAuthRoute } from '@/lib/services/pds/oauth/route'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

export const OPTIONS = async (): Promise<Response> =>
  oauthOptionsResponse('POST, OPTIONS')

export const POST = traceApiRoute(
  'pdsOAuthRevoke',
  withPdsOAuthRoute('/api/atproto-oauth/revoke', async (context) => {
    await handlePdsOAuthRevoke(context)
    return oauthJsonResponse({}, { nonce: context.nonce })
  })
)
