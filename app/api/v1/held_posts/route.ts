import { z } from 'zod'

import { serializeHeldPost } from '@/lib/services/contentChecks/serializeHeldPosts'
import {
  OAuthGuardAnyScope,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { Scope } from '@/lib/types/database/operations'
import { HttpMethod } from '@/lib/utils/http-headers'
import { buildPaginationLinkHeader } from '@/lib/utils/paginationLinkHeader'
import { ERROR_400, apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

const QuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(40).default(20),
  max_id: z.string().max(255).optional()
})

export const OPTIONS = defaultOptions(CORS_HEADERS)

// The author's own posts that a content check kept back, newest first.
export const GET = traceApiRoute(
  'getHeldPosts',
  OAuthGuardAnyScope(
    [Scope.enum.read, Scope.enum['read:statuses']],
    async (req, { database, currentActor }) => {
      const query = QuerySchema.safeParse(
        Object.fromEntries(new URL(req.url).searchParams)
      )
      if (!query.success) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }
      const { limit, max_id: maxId } = query.data
      const posts = await database.getHeldPosts({
        actorId: currentActor.id,
        limit,
        maxId
      })
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: await Promise.all(
          posts.map((post) =>
            serializeHeldPost(database, post, currentActor.account?.id)
          )
        ),
        additionalHeaders: buildPaginationLinkHeader({
          host: headerHost(req.headers),
          path: '/api/v1/held_posts',
          limit,
          nextMaxId: posts.length === limit ? posts[posts.length - 1].id : null,
          prevMinId: null
        })
      })
    },
    { errorResponse: corsErrorResponse(CORS_HEADERS) }
  )
)
