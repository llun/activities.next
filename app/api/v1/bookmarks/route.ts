import { UNFILED_BOOKMARK_FOLDER } from '@/lib/services/bookmarks/constants'
import { getBookmarkedStatusesPage } from '@/lib/services/bookmarks/getBookmarkedStatusesPage'
import { OAuthGuardAnyScope } from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getMastodonStatuses } from '@/lib/services/mastodon/getMastodonStatus'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { TimelineFormat } from '@/lib/services/timelines/const'
import { Scope } from '@/lib/types/database/operations'
import { cleanJson } from '@/lib/utils/cleanJson'
import { HttpMethod } from '@/lib/utils/http-headers'
import { buildPaginationLinkHeader } from '@/lib/utils/paginationLinkHeader'
import { ERROR_404, apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 40

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const GET = traceApiRoute(
  'getBookmarks',
  OAuthGuardAnyScope(
    [Scope.enum.read, Scope.enum['read:bookmarks']],
    async (req, { database, currentActor }) => {
      const url = new URL(req.url)
      const parsedLimit = parseInt(
        url.searchParams.get('limit') || `${DEFAULT_LIMIT}`,
        10
      )
      const limit =
        Number.isSafeInteger(parsedLimit) && parsedLimit > 0
          ? Math.min(parsedLimit, MAX_LIMIT)
          : DEFAULT_LIMIT
      const format = url.searchParams.get('format')

      // An Activities.next extension: one of the viewer's own folders, or
      // `none` for the unfiled bookmarks. Without it the list is unchanged.
      const folderParam = url.searchParams.get('folder_id') || undefined
      if (
        folderParam &&
        folderParam !== UNFILED_BOOKMARK_FOLDER &&
        !(await database.getBookmarkFolder({
          id: folderParam,
          actorId: currentActor.id
        }))
      ) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }
      const folderId =
        folderParam === UNFILED_BOOKMARK_FOLDER ? null : folderParam

      const { statuses, nextMaxBookmarkId, prevMinBookmarkId } =
        await getBookmarkedStatusesPage({
          database,
          actorId: currentActor.id,
          currentActor,
          limit,
          maxId: url.searchParams.get('max_id'),
          minId: url.searchParams.get('min_id'),
          sinceId: url.searchParams.get('since_id'),
          folderId
        })

      if (format === TimelineFormat.enum.activities_next) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: {
            statuses: prepareStatusesForWeb(statuses).map((status) =>
              cleanJson(status)
            ),
            nextMaxBookmarkId,
            prevMinBookmarkId
          }
        })
      }

      const mastodonStatuses = await getMastodonStatuses(
        database,
        statuses,
        currentActor.id
      )

      const additionalHeaders = buildPaginationLinkHeader({
        host: headerHost(req.headers),
        path: '/api/v1/bookmarks',
        limit,
        nextMaxId: nextMaxBookmarkId,
        prevMinId: prevMinBookmarkId,
        extraParams: { folder_id: folderParam }
      })

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: mastodonStatuses,
        additionalHeaders
      })
    }
  )
)
