import { getConfig } from '@/lib/config'
import { OAuthGuardAnyScope } from '@/lib/services/guards/OAuthGuard'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { getReadableStatus } from '@/lib/services/statusRouteAccess'
import { Scope } from '@/lib/types/database/operations'
import { isBlueskyStatus } from '@/lib/types/domain/status'
import { HttpMethod } from '@/lib/utils/http-headers'
import { getClientStatusId } from '@/lib/utils/publicId'
import {
  ERROR_404,
  apiCorsError,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { getEditableText } from '@/lib/utils/text/storedHtmlToMarkdown'
import { blueskyStatusHtmlToRecordText } from '@/lib/utils/text/storedHtmlToPlainText'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

export const GET = traceApiRoute(
  'getStatusSource',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.read, Scope.enum['read:statuses']],
    async (req, context) => {
      const { database, currentActor, params } = context
      const encodedStatusId = (await params).id
      if (!encodedStatusId) return apiCorsError(req, CORS_HEADERS, 404)

      const statusId = await resolveStatusIdParam(database, encodedStatusId)
      const status = await getReadableStatus({
        database,
        statusId,
        currentActor,
        withReplies: false
      })
      if (!status) return apiCorsError(req, CORS_HEADERS, 404)

      // Only note and poll statuses have text content
      if (status.type === 'Announce') {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: {
          id: getClientStatusId(status),
          // Mastodon's source is what the author edits: Markdown, never
          // stored HTML. Only the caller's own post is turned back into
          // Markdown; anyone else's text (a remote post can be large) is
          // returned as stored.
          // A Bluesky post's source is its record's own text, what an edit
          // of it changes.
          text: isBlueskyStatus(status)
            ? blueskyStatusHtmlToRecordText(status.text ?? '')
            : status.actorId === currentActor.id
              ? getEditableText(status, { localHost: getConfig().host })
              : (status.text ?? ''),
          spoiler_text: status.summary ?? ''
        }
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
