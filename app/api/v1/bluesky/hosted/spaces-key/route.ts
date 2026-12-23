import { z } from 'zod'

import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import {
  checkCurrentPassword,
  hostedBlueskyRouteResponse
} from '@/lib/services/pds/routeResponse'
import {
  publishPdsKemKey,
  reviewPdsKemPublish
} from '@/lib/services/pds/spaces/kemPublish'
import type { HttpMethod } from '@/lib/utils/http-headers'
import { apiCorsError } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const METHODS: HttpMethod[] = ['POST']

const SpacesKeyBody = z.discriminatedUnion('step', [
  // A POST: the first review creates the account's key.
  z.object({ step: z.literal('review') }),
  z.object({
    step: z.literal('publish'),
    // The review's `prev`.
    reviewedPrev: z.string().min(1).max(200),
    // Checked by `checkCurrentPassword` so missing/wrong passwords answer 403.
    currentPassword: z.string().optional()
  })
])

const NO_PASSWORD_MESSAGE =
  'Set a password before publishing the Spaces key. Use "Forgot password" to set one; the link is sent to your email address.'

export const POST = traceApiRoute(
  'stepHostedBlueskySpacesKey',
  AuthenticatedGuard(async (req, { currentActor, database }) => {
    const parsed = SpacesKeyBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return apiCorsError(req, METHODS, 400)

    const input = parsed.data
    if (input.step === 'review') {
      return hostedBlueskyRouteResponse(req, METHODS, () =>
        reviewPdsKemPublish({ database, actor: currentActor })
      )
    }

    const refused = await checkCurrentPassword(
      req,
      currentActor,
      input.currentPassword,
      METHODS,
      NO_PASSWORD_MESSAGE
    )
    if (refused) return refused
    return hostedBlueskyRouteResponse(req, METHODS, () =>
      publishPdsKemKey({
        database,
        actor: currentActor,
        reviewedPrev: input.reviewedPrev
      })
    )
  })
)
