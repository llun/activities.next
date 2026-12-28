import { Database } from '@/lib/database/types'
import { NotificationType } from '@/lib/types/database/operations'

import { isEmailNotificationOn } from './notificationChannelDefaults'

/**
 * Check if email notifications are enabled for a specific notification type.
 * A type the actor never set follows its default (`EMAIL_OFF_BY_DEFAULT`):
 * on, except the frequent kinds (likes, reposts, reactions, new posts, ended
 * polls, edits).
 * @param database Database instance
 * @param actorId Actor ID to check settings for
 * @param notificationType Notification type to check
 * @returns true if email should be sent, false otherwise
 */
export const shouldSendEmailForNotification = async (
  database: Database,
  actorId: string,
  notificationType: NotificationType
): Promise<boolean> => {
  const settings = await database.getActorSettings({ actorId })
  return isEmailNotificationOn(settings?.emailNotifications, notificationType)
}
