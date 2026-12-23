import { z } from 'zod'

import { PER_PAGE_LIMIT } from '@/lib/database/constants'
import { getLocalDomainScope } from '@/lib/services/domains/localScope'
import {
  OptionalOAuthGuard,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getMastodonTag } from '@/lib/services/mastodon/getMastodonTag'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { TimelineFormat } from '@/lib/services/timelines/const'
import {
  getFilteredStatusPage,
  normalizeTimelineLimit
} from '@/lib/services/timelines/getFilteredTimelinePage'
import { getTagHistory } from '@/lib/services/trends/tagHistory'
import { Scope } from '@/lib/types/database/operations'
import { cleanJson } from '@/lib/utils/cleanJson'
import { HttpMethod } from '@/lib/utils/http-headers'
import { ERROR_400, apiResponse, defaultOptions } from '@/lib/utils/response'
import {
  MAX_ENCODED_HASHTAG_PARAM_LENGTH,
  normalizeHashtagParam
} from '@/lib/utils/text/mastodonHashtag'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

const Params = z.object({
  // Cap the raw (percent-encoded) param; normalizeHashtagParam enforces the
  // 255-char limit on the decoded name so Unicode tags aren't rejected early.
  tag: z.string().max(MAX_ENCODED_HASHTAG_PARAM_LENGTH)
})

interface RouteParams {
  tag: string
}

export const GET = traceApiRoute(
  'getHashtagTimeline',
  OptionalOAuthGuard<RouteParams>(
    [Scope.enum.read],
    async (req, context) => {
      const { database, currentActor, params: routeParams } = context
      const params = await routeParams
      const parseResult = Params.safeParse(params)
      if (!parseResult.success)
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })

      const tag = normalizeHashtagParam(parseResult.data.tag)
      if (!tag)
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })

      const url = new URL(req.url)
      const scope = await getLocalDomainScope(database, headerHost(req.headers))
      const format = url.searchParams.get('format')

      // Default Mastodon behavior: GET /api/v1/tags/:id returns the Tag entity,
      // including whether the current actor follows it.
      // https://docs.joinmastodon.org/methods/tags/#get
      if (format !== TimelineFormat.enum.activities_next) {
        const [following, featuring, history] = await Promise.all([
          currentActor
            ? database.isFollowingTag({
                actorId: currentActor.id,
                name: tag
              })
            : Promise.resolve(false),
          currentActor
            ? database
                .getFeaturedTagByName({ actorId: currentActor.id, name: tag })
                .then((featured) => featured !== null)
            : Promise.resolve(false),
          getTagHistory(database, tag, scope)
        ])
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: getMastodonTag(tag, following, history, featuring, scope)
        })
      }

      // Legacy in-app timeline payload (format=activities_next), still consumed
      // by the web client. The Mastodon-standard hashtag timeline now lives at
      // GET /api/v1/timelines/tag/:hashtag.
      const maxStatusIdParam = url.searchParams.get('max_id')
      const limitParam = url.searchParams.get('limit')
      const parsedLimit = limitParam ? parseInt(limitParam, 10) : PER_PAGE_LIMIT
      const effectiveLimit = normalizeTimelineLimit(parsedLimit)
      const maxStatusId = maxStatusIdParam
        ? await resolveStatusIdParam(database, maxStatusIdParam)
        : null

      const { statuses, nextMaxStatusId } = await getFilteredStatusPage({
        database,
        actorId: currentActor?.id,
        maxStatusId,
        limit: effectiveLimit,
        // Public surface: hide silenced authors (and suspended, always).
        surface: 'public',
        fetchBatch: ({ maxStatusId, limit }) =>
          database.getStatusesByHashtag({
            hashtag: tag,
            scope,
            // This is the load-more endpoint behind the web hashtag page, so it
            // must hydrate for the same viewer the server-rendered first page
            // did — otherwise the viewer's own reaction, like, bookmark and
            // boost state flip to false halfway down one scroll.
            currentActorId: currentActor?.id,
            limit,
            maxStatusId: maxStatusId ?? undefined
          })
      })

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: {
          statuses: prepareStatusesForWeb(statuses).map((item) =>
            cleanJson(item)
          ),
          nextMaxStatusId
        }
      })
    },
    { errorResponse: corsErrorResponse(CORS_HEADERS) }
  ),
  {
    addAttributes: async (_req, context) => {
      const { tag } = await context.params
      return { tag }
    }
  }
)
