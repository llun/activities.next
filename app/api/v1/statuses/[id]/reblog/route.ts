import { z } from 'zod'

import { userAnnounce } from '@/lib/actions/announce'
import { movedAccountResponse } from '@/lib/services/accounts/movedAccount'
import {
  actionLimitResponse,
  checkInteractionLimit
} from '@/lib/services/billing/checkActionLimits'
import {
  blueskyInteractionFailure,
  repostBlueskyPost
} from '@/lib/services/bluesky/interactions'
import { OAuthGuardAnyScope } from '@/lib/services/guards/OAuthGuard'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import {
  mastodonStatusResponse,
  refetchedStatusResponse
} from '@/lib/services/mastodon/statusActionResponse'
import { getReadableStatusForAction } from '@/lib/services/statuses/getReadableStatusForAction'
import { Scope } from '@/lib/types/database/operations'
import {
  Status,
  getOriginalStatus,
  isBlueskyStatus
} from '@/lib/types/domain/status'
import { getRequestBody } from '@/lib/utils/getRequestBody'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_422,
  apiCorsError,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

// Mastodon's reblog endpoint accepts an optional visibility param. Boosts can
// only be public, unlisted, or private (limited/direct are not valid), and the
// param defaults to the booster's default privacy (public here) when omitted.
const ReblogBodySchema = z.object({
  visibility: z.enum(['public', 'unlisted', 'private']).optional()
})

export const POST = traceApiRoute(
  'reblogStatus',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.write, Scope.enum['write:statuses']],
    async (req, context) => {
      const { database, currentActor, params } = context
      const moved = movedAccountResponse(req, CORS_HEADERS, currentActor)
      if (moved) return moved
      const encodedStatusId = (await params).id
      if (!encodedStatusId) return apiCorsError(req, CORS_HEADERS, 404)

      // getRequestBody calls req.json() for a JSON content type, which rejects on
      // an empty or malformed body; catch it so a bad body yields a 422 rather
      // than an untraced 500.
      let rawBody: Record<string, unknown>
      try {
        rawBody = await getRequestBody(req)
      } catch {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_422,
          responseStatusCode: 422
        })
      }
      const parsedBody = ReblogBodySchema.safeParse(rawBody)
      if (!parsedBody.success)
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_422,
          responseStatusCode: 422
        })

      const statusId = await resolveStatusIdParam(database, encodedStatusId)
      const status = await getReadableStatusForAction({
        database,
        statusId,
        currentActor,
        withReplies: false
      })
      if (!status) return apiCorsError(req, CORS_HEADERS, 404)
      // Boosting it again changes nothing, so it costs nothing.
      const checkLimit = async () =>
        (await database.getActorAnnouncedStatusId({
          actorId: currentActor.id,
          originalStatusId: getOriginalStatus(status).id
        }))
          ? null
          : checkInteractionLimit(database, currentActor)
      if (isBlueskyStatus(status)) {
        if (parsedBody.data.visibility === 'private') {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: {
              error:
                'Bluesky reposts are public: Bluesky has no followers-only posts.'
            },
            responseStatusCode: 422
          })
        }
        const planLimit = await checkLimit()
        if (planLimit) return actionLimitResponse(req, CORS_HEADERS, planLimit)
        let announceStatus: Status
        try {
          announceStatus = await repostBlueskyPost(
            database,
            currentActor,
            getOriginalStatus(status).id,
            { visibility: parsedBody.data.visibility }
          )
        } catch (error) {
          const failure = blueskyInteractionFailure(error)
          if (!failure) throw error
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: failure.error },
            responseStatusCode: failure.status
          })
        }
        return refetchedStatusResponse({
          req,
          database,
          currentActor,
          statusId: announceStatus.id,
          allowedMethods: CORS_HEADERS
        })
      }

      const planLimit = await checkLimit()
      if (planLimit) return actionLimitResponse(req, CORS_HEADERS, planLimit)
      const announceStatus = await userAnnounce({
        currentActor,
        statusId: status.id,
        database,
        visibility: parsedBody.data.visibility
      })

      if (!announceStatus) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_422,
          responseStatusCode: 422
        })
      }

      return mastodonStatusResponse({
        req,
        database,
        currentActor,
        status: announceStatus,
        allowedMethods: CORS_HEADERS
      })
    }
  ),
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { statusId: params?.id || 'unknown' }
    }
  }
)
