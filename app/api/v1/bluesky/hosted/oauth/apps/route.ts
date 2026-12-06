import { z } from 'zod'

import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import {
  listHostedOAuthApps,
  signOutHostedOAuthApp
} from '@/lib/services/pds/oauth/hostedApps'
import { hostedBlueskyRouteResponse } from '@/lib/services/pds/routeResponse'
import type { HttpMethod } from '@/lib/utils/http-headers'
import { apiCorsError } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const METHODS: HttpMethod[] = ['GET', 'DELETE']

const SignOutBody = z.object({ clientId: z.string().min(1).max(2048) })

export const GET = traceApiRoute(
  'listHostedBlueskyOAuthApps',
  AuthenticatedGuard(async (req, { currentActor, database }) =>
    hostedBlueskyRouteResponse(req, METHODS, () =>
      listHostedOAuthApps({ database, actor: currentActor })
    )
  )
)

// Sign out needs no password: it only takes access away, and the app can ask
// again.
export const DELETE = traceApiRoute(
  'signOutHostedBlueskyOAuthApp',
  AuthenticatedGuard(async (req, { currentActor, database }) => {
    const parsed = SignOutBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return apiCorsError(req, METHODS, 400)
    return hostedBlueskyRouteResponse(req, METHODS, () =>
      signOutHostedOAuthApp({
        database,
        actor: currentActor,
        clientId: parsed.data.clientId
      })
    )
  })
)
