import { PER_PAGE_LIMIT } from '@/lib/database/constants'
import {
  annotateMastodonStatusesWithFilters,
  dropHideMatchesFromStatuses,
  getActiveFilters
} from '@/lib/services/filters/applyFilters'
import { OAuthGuardAnyScope } from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getClientStatusCursors } from '@/lib/services/mastodon/clientCursor'
import { getMastodonStatuses } from '@/lib/services/mastodon/getMastodonStatus'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { expectedActorMismatchResponse } from '@/lib/services/statuses/expectedActorMismatch'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { TimelineFormat } from '@/lib/services/timelines/const'
import { normalizeTimelineLimit } from '@/lib/services/timelines/getFilteredTimelinePage'
import { Scope } from '@/lib/types/database/operations'
import { cleanJson } from '@/lib/utils/cleanJson'
import { HttpMethod } from '@/lib/utils/http-headers'
import { ERROR_404, apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

export const GET = traceApiRoute(
  'getConversationStatuses',
  OAuthGuardAnyScope<Params>(
    [
      Scope.enum.read,
      Scope.enum['read:conversations'],
      Scope.enum['read:statuses']
    ],
    async (req, { database, currentActor, params }) => {
      const actorMismatch = expectedActorMismatchResponse(
        req,
        currentActor.id,
        CORS_HEADERS
      )
      if (actorMismatch) return actorMismatch
      const { id } = await params
      const url = new URL(req.url)
      const limit = normalizeTimelineLimit(
        parseInt(url.searchParams.get('limit') || `${PER_PAGE_LIMIT}`, 10)
      )
      const minStatusIdParam =
        url.searchParams.get('since_id') || url.searchParams.get('min_id')
      const maxStatusIdParam = url.searchParams.get('max_id')
      const minStatusId = minStatusIdParam
        ? await resolveStatusIdParam(database, minStatusIdParam)
        : null
      const maxStatusId = maxStatusIdParam
        ? await resolveStatusIdParam(database, maxStatusIdParam)
        : null
      const filterRecords = await getActiveFilters(
        database,
        currentActor.id,
        'home'
      )

      // Backfill loop: when hide filters drop rows we re-query past the last
      // scanned id until we either fill the requested page (with a peek row
      // so we can advertise next), exhaust the conversation, or hit the
      // iteration cap.
      type ConversationStatus = Awaited<
        ReturnType<typeof database.getDirectConversationStatuses>
      >[number]
      const MAX_BACKFILL_ITERATIONS = 5
      const visibleStatuses: ConversationStatus[] = []
      let cursor: string | null = maxStatusId
      let exhausted = false
      let lastScannedStatusId: string | null = null

      for (
        let iteration = 0;
        visibleStatuses.length <= limit && iteration < MAX_BACKFILL_ITERATIONS;
        iteration++
      ) {
        const batch = await database.getDirectConversationStatuses({
          actorId: currentActor.id,
          conversationId: id,
          limit: limit + 1,
          minStatusId,
          maxStatusId: cursor
        })
        if (batch.length === 0) {
          // An empty first page is an empty conversation or none of the
          // caller's: not theirs, or hidden.
          if (
            iteration === 0 &&
            !(await database.getDirectConversation({
              actorId: currentActor.id,
              conversationId: id
            }))
          ) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_404,
              responseStatusCode: 404
            })
          }
          exhausted = true
          break
        }
        const filtered = dropHideMatchesFromStatuses(batch, filterRecords)
        visibleStatuses.push(...filtered)
        cursor = batch[batch.length - 1].id
        lastScannedStatusId = cursor
        if (batch.length < limit + 1) {
          exhausted = true
          break
        }
      }

      const hasMoreStatuses = visibleStatuses.length > limit
      const statuses = visibleStatuses.slice(0, limit)
      let nextMaxStatusId: string | null = null
      if (hasMoreStatuses && statuses.length > 0) {
        nextMaxStatusId = statuses[statuses.length - 1].id
      } else if (!exhausted && lastScannedStatusId) {
        nextMaxStatusId = lastScannedStatusId
      }
      const prevMinStatusId = statuses.length > 0 ? statuses[0].id : null

      if (
        url.searchParams.get('format') === TimelineFormat.enum.activities_next
      ) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: {
            statuses: prepareStatusesForWeb(statuses).map((status) =>
              cleanJson(status)
            ),
            nextMaxStatusId
          }
        })
      }

      const host = headerHost(req.headers)
      // nextMaxStatusId can be `lastScannedStatusId` — a status the scan walked
      // past but filtered out of the page — so the boundary is not always on the
      // page; getClientStatusCursors falls back to a single batched lookup.
      const [nextCursor, prevCursor] = await getClientStatusCursors(
        database,
        statuses,
        [nextMaxStatusId, prevMinStatusId]
      )
      const nextLink = nextCursor
        ? `<https://${host}/api/v1/conversations/${id}/statuses?limit=${limit}&max_id=${nextCursor}>; rel="next"`
        : null
      const prevLink = prevCursor
        ? `<https://${host}/api/v1/conversations/${id}/statuses?limit=${limit}&min_id=${prevCursor}>; rel="prev"`
        : null
      const links = [nextLink, prevLink].filter(Boolean).join(', ')
      const mastodonStatuses = await getMastodonStatuses(
        database,
        statuses,
        currentActor.id
      )
      const annotatedStatuses = annotateMastodonStatusesWithFilters(
        mastodonStatuses,
        statuses,
        filterRecords
      )

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: annotatedStatuses,
        additionalHeaders: [
          ...(links.length > 0 ? [['Link', links] as [string, string]] : [])
        ]
      })
    }
  )
)
