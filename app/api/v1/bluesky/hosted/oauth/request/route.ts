import type { NextRequest } from 'next/server'

import { getPdsOAuthConsentRequest } from '@/lib/services/pds/oauth/consent'
import { withPdsOAuthConsentRoute } from '@/lib/services/pds/oauth/consentRoute'
import { hostedBlueskyRouteResponse } from '@/lib/services/pds/routeResponse'
import type { HttpMethod } from '@/lib/utils/http-headers'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const METHODS: HttpMethod[] = ['GET']

export const GET = traceApiRoute(
  'getHostedBlueskyOAuthRequest',
  withPdsOAuthConsentRoute(
    async (req: NextRequest, { actor, database, servedDomain }) => {
      const response = await hostedBlueskyRouteResponse(req, METHODS, () =>
        getPdsOAuthConsentRequest({
          database,
          actor,
          requestUri: req.nextUrl.searchParams.get('request_uri'),
          servedDomain
        })
      )
      response.headers.set('Cache-Control', 'no-store')
      return response
    }
  )
)
