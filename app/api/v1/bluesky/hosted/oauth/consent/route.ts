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

// Allow names the account; deny may come from someone with no account here.
const ConsentBody = z.discriminatedUnion('decision', [
  z.object({
    request_uri: z.string().min(1),
    did: z.string().min(1),
    decision: z.literal('allow')
  }),
  z.object({
    request_uri: z.string().min(1),
    decision: z.literal('deny')
  })
])

export const POST = traceApiRoute(
  'submitHostedBlueskyOAuthConsent',
  withPdsOAuthConsentRoute(
    async (req: NextRequest, { actor, database, servedDomain }) => {
      const parsed = ConsentBody.safeParse(await req.json().catch(() => null))
      if (!parsed.success) return apiCorsError(req, METHODS, 400)
      const response = await hostedBlueskyRouteResponse(req, METHODS, () =>
        submitPdsOAuthConsent({
          database,
          actor,
          requestUri: parsed.data.request_uri,
          did: parsed.data.decision === 'allow' ? parsed.data.did : null,
          decision: parsed.data.decision,
          servedDomain
        })
      )
      response.headers.set('Cache-Control', 'no-store')
      return response
    }
  )
)
