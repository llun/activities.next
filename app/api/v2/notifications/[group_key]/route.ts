import { getDatabase } from '@/lib/database'
import { getActiveFilters } from '@/lib/services/filters/applyFilters'
import { OAuthGuardAnyScope } from '@/lib/services/guards/OAuthGuard'
import { isActorActiveAdmin } from '@/lib/services/guards/accountState'
import {
  getNotificationGroupsEnvelope,
  prepareGroupedNotifications
} from '@/lib/services/notifications/getNotificationGroupsEnvelope'
import { groupNotifications } from '@/lib/services/notifications/groupNotifications'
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

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  group_key: string
}

export const GET = traceApiRoute(
  'getGroupedNotification',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.read, Scope.enum['read:notifications']],
    async (req, { currentActor, params }) => {
      const database = getDatabase()
      if (!database) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_500,
          responseStatusCode: 500
        })
      }

      const rawGroupKey = (await params).group_key
      const groupKey = rawGroupKey.startsWith('ungrouped-')
        ? rawGroupKey.slice('ungrouped-'.length)
        : rawGroupKey
      // Mirror the list endpoint: hide policy-filtered notifications by default.
      const notifications = await database.getNotificationsForGroupKey({
        actorId: currentActor.id,
        groupKey,
        includeFiltered: false,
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

      // Apply the same content filters as the list route.
      const filterRecords = await getActiveFilters(
        database,
        currentActor.id,
        'notifications'
      )

      // For ungrouped- keys, disable grouping so the stored groupKey is not used
      // and the returned group_key matches the client's request (legacy null-key
      // follows surface here as their own ungrouped-<id> entry). Otherwise the
      // client addressed one specific shared key, so group all fetched rows into
      // that single group regardless of the default groupable types — e.g. a
      // mention:* key is only ever obtained via an explicit grouped_types=mention
      // request, where grouping it is correct.
      const grouped = rawGroupKey.startsWith('ungrouped-')
        ? groupNotifications(notifications, false)
        : prepareGroupedNotifications(notifications)
      const envelope = await getNotificationGroupsEnvelope(
        database,
        grouped,
        currentActor.id,
        filterRecords,
        isActorActiveAdmin(currentActor)
      )

      // If the content filter or missing status removed the only group, return 404
      // rather than 200 with an empty notification_groups array.
      if (envelope.notification_groups.length === 0) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }

      return apiResponse({ req, allowedMethods: CORS_HEADERS, data: envelope })
    }
  )
)
