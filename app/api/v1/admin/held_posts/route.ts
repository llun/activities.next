import { NextRequest } from 'next/server'
import { z } from 'zod'

import { HeldPostState } from '@/lib/database/domains/contentCheck/types'
import { hydrateAdminAccounts } from '@/lib/services/admin/serializeAdminAccounts'
import { serializeHeldPost } from '@/lib/services/contentChecks/serializeHeldPosts'
import { AdminApiGuard } from '@/lib/services/guards/AdminApiGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { HttpMethod } from '@/lib/utils/http-headers'
import { buildPaginationLinkHeader } from '@/lib/utils/paginationLinkHeader'
import { getClientActorId } from '@/lib/utils/publicId'
import { ERROR_400, apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

const QuerySchema = z.object({
  // Those a moderator has to decide, unless another state is asked for.
  state: HeldPostState.default('held'),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  max_id: z.string().max(255).optional()
})

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const GET = traceApiRoute(
  'adminListHeldPosts',
  AdminApiGuard(
    CORS_HEADERS,
    async (req: NextRequest, { database }) => {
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
      const { state, limit, max_id: maxId } = query.data
      const posts = await database.getHeldPosts({
        states: [state],
        limit,
        maxId
      })
      const records = await database.getAdminAccountRecords({
        actorIds: [...new Set(posts.map(({ actorId }) => actorId))]
      })
      const accounts = new Map(
        (await hydrateAdminAccounts(database, records)).map((account) => [
          account.id,
          account
        ])
      )
      const accountOf = new Map(
        records.map(({ actor }) => [
          actor.id,
          accounts.get(getClientActorId(actor))
        ])
      )
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: await Promise.all(
          posts.map(async (post) => ({
            ...(await serializeHeldPost(database, post)),
            account: accountOf.get(post.actorId) ?? null
          }))
        ),
        additionalHeaders: buildPaginationLinkHeader({
          host: headerHost(req.headers),
          path: '/api/v1/admin/held_posts',
          limit,
          extraParams: { state },
          nextMaxId: posts.length === limit ? posts[posts.length - 1].id : null,
          prevMinId: null
        })
      })
    },
    { resource: 'reports' }
  )
)
