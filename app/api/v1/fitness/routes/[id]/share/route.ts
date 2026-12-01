import crypto from 'crypto'

import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import { PlannedRouteIdSchema } from '@/lib/services/fitness-planned-routes/requests'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

interface Params {
  id: string
}

// 16 random bytes → a 22-character URL-safe token: the link is the capability.
// Never log it: anyone holding it can read the route.
const generateShareToken = () => crypto.randomBytes(16).toString('base64url')

export const POST = traceApiRoute(
  'shareFitnessPlannedRoute',
  AuthenticatedGuard<Params>(
    async (req, { currentActor, database, params }) => {
      const id = PlannedRouteIdSchema.safeParse((await params)?.id)
      if (!id.success) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
      const owner = { id: id.data, actorId: currentActor.id }

      const existing = await database.getFitnessPlannedRoute(owner)
      if (!existing) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)

      const answer = (shareToken: string) =>
        apiResponse({
          req,
          allowedMethods: [],
          data: { shareToken },
          responseStatusCode: HTTP_STATUS.OK
        })

      // Idempotent: a shared route keeps its link.
      if (existing.shareToken) return answer(existing.shareToken)

      // A second attempt only after a token collision.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const shareToken = generateShareToken()
        let stored: boolean
        try {
          stored = await database.setFitnessPlannedRouteShareToken({
            ...owner,
            shareToken
          })
        } catch (error) {
          // The driver's error can quote the clashing token, so it is neither
          // rethrown nor logged.
          if (isUniqueConstraintError(error)) continue
          throw error
        }
        if (stored) return answer(shareToken)

        // The write only lands while the token is null: a concurrent request
        // won, so answer the token it stored.
        const current = await database.getFitnessPlannedRoute(owner)
        if (!current) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
        if (current.shareToken) return answer(current.shareToken)
        return apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
      }
      return apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }
  )
)

export const DELETE = traceApiRoute(
  'unshareFitnessPlannedRoute',
  AuthenticatedGuard<Params>(
    async (req, { currentActor, database, params }) => {
      const id = PlannedRouteIdSchema.safeParse((await params)?.id)
      if (!id.success) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)

      const cleared = await database.clearFitnessPlannedRouteShareToken({
        id: id.data,
        actorId: currentActor.id
      })
      if (!cleared) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)

      return apiResponse({
        req,
        allowedMethods: [],
        data: { shared: false },
        responseStatusCode: HTTP_STATUS.OK
      })
    }
  )
)
