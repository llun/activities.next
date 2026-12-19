import { OAuthGuardAnyScope } from '@/lib/services/guards/OAuthGuard'
import { isActorActiveAdmin } from '@/lib/services/guards/accountState'
import { getMastodonNotification } from '@/lib/services/notifications/getMastodonNotification'
import { notificationExcludeTypesFor } from '@/lib/services/notifications/viewerNotificationTypes'
import { Scope } from '@/lib/types/database/operations'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_404,
  ERROR_500,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.GET,
  HttpMethod.enum.POST
]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

// Mastodon's `supported_types[]` query param is accepted and ignored: every
// internal notification type maps to a first-class Mastodon type, so there is
// never an unsupported type that would need a fallback representation.
export const GET = traceApiRoute(
  'getNotification',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.read, Scope.enum['read:notifications']],
    async (req, { currentActor, database, params }) => {
      if (!database) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_500,
          responseStatusCode: 500
        })
      }

      const id = (await params).id

      const notifications = await database.getNotifications({
        actorId: currentActor.id,
        ids: [id],
        limit: 1,
        includeFiltered: true,
        excludeTypes: notificationExcludeTypesFor(currentActor)
      })

      if (notifications.length === 0) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }

      const mastodonNotification = await getMastodonNotification(
        database,
        notifications[0],
        {
          currentActorId: currentActor.id,
          viewerIsAdmin: isActorActiveAdmin(currentActor)
        }
      )

      if (!mastodonNotification) {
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
        data: mastodonNotification
      })
    }
  )
)

export const POST = traceApiRoute(
  'dismissNotificationById',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.write, Scope.enum['write:notifications']],
    async (req, { currentActor, database, params }) => {
      if (!database) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_500,
          responseStatusCode: 500
        })
      }

      const id = (await params).id

      // Verify ownership (include filtered so filtered notifications can be dismissed)
      const notifications = await database.getNotifications({
        actorId: currentActor.id,
        ids: [id],
        limit: 1,
        includeFiltered: true
      })

      if (notifications.length === 0) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }

      await database.deleteNotification(id)

      return apiResponse({ req, allowedMethods: CORS_HEADERS, data: {} })
    }
  )
)
