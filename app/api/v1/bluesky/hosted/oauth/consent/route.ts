import type { NextRequest } from 'next/server'
import { z } from 'zod'

import { submitPdsOAuthConsent } from '@/lib/services/pds/oauth/consent'
import { withPdsOAuthConsentRoute } from '@/lib/services/pds/oauth/consentRoute'
import { hostedBlueskyRouteResponse } from '@/lib/services/pds/routeResponse'
import type { HttpMethod } from '@/lib/utils/http-headers'
import { apiCorsError } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const METHODS: HttpMethod[] = ['POST']

const ConsentBody = z.object({
  request_uri: z.string().min(1),
  did: z.string().min(1),
  decision: z.enum(['allow', 'deny'])
})

export const POST = traceApiRoute(
  'submitHostedBlueskyOAuthConsent',
  withPdsOAuthConsentRoute(async (req: NextRequest, { actor, database }) => {
    const parsed = ConsentBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return apiCorsError(req, METHODS, 400)
    const response = await hostedBlueskyRouteResponse(req, METHODS, () =>
      submitPdsOAuthConsent({
        database,
        actor,
        requestUri: parsed.data.request_uri,
        did: parsed.data.did,
        decision: parsed.data.decision
      })
    )
    response.headers.set('Cache-Control', 'no-store')
    return response
  })
)
