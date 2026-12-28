import { MAX_UNREAD_COUNT } from '@/lib/services/notifications/unreadCountLimit'
import { EXPECTED_ACTOR_HEADER } from '@/lib/services/statuses/expectedActor'

import { throwApiError } from './http'

export interface MarkNotificationsReadParams {
  notificationIds: string[]
}

/**
 * Marks the given notifications as read for the current actor
 */
export const markNotificationsRead = async ({
  notificationIds
}: MarkNotificationsReadParams) => {
  const response = await fetch('/api/v1/notifications/read', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      notification_ids: notificationIds
    })
  })
  return response.ok
}

export interface GetUnreadNotificationsCountParams {
  /** The count is refused (409) unless this is still the signed-in profile. */
  expectedActorId: string
  signal?: AbortSignal
}

/**
 * How many unread notifications the profile has, up to the route's maximum
 */
export const getUnreadNotificationsCount = async ({
  expectedActorId,
  signal
}: GetUnreadNotificationsCountParams): Promise<number> => {
  const response = await fetch(
    `/api/v1/notifications/unread_count?limit=${MAX_UNREAD_COUNT}`,
    {
      cache: 'no-store',
      headers: { [EXPECTED_ACTOR_HEADER]: expectedActorId },
      signal
    }
  )
  if (!response.ok) {
    return throwApiError(response, 'Failed to load the unread count')
  }
  const { count } = await response.json()
  if (typeof count !== 'number') throw new Error('Unreadable unread count')
  return count
}
