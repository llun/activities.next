import { Database } from '@/lib/database/types'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildNewPostEmail } from '@/lib/services/email/templates/status'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { NotificationType } from '@/lib/types/database/operations'
import { FollowStatus } from '@/lib/types/domain/follow'
import { EditableStatus, Status, StatusType } from '@/lib/types/domain/status'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getStatusVisibility } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

// Mastodon's Status::REAL_TIME_WINDOW: a post older than this is a backfill
// (an outbox fetch, a thread or quote resolved on read, an imported archive),
// not one being published now, so it alerts no one.
export const POST_ALERT_REAL_TIME_WINDOW_MS = 6 * 60 * 60 * 1000

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase() || null
  } catch {
    return null
  }
}

// Mastodon's FeedInsertWorker#notify?: a post alerts only when it goes into
// the follower's Home, is not a repost, and is not a reply to someone else (a
// thread of the author's own replies does alert).
const isAlertablePost = async (
  database: Database,
  status: EditableStatus
): Promise<boolean> => {
  // A direct post never reaches Home; its recipients get a mention.
  if (getStatusVisibility(status) === 'direct') return false
  if (!status.reply) return true
  const parent = await database.getStatus({
    statusId: status.reply,
    withReplies: false
  })
  // A parent this server never stored is someone else's.
  return parent?.actorId === status.actorId
}

/**
 * Creates the `status` notification ("<Name> posted") for every local account
 * that follows the post's author with post alerts on (`follows.notify`), and
 * sends its push and, when the member turned it on, its email.
 *
 * Called once a new post is stored, local or from the inbox. It skips what
 * Mastodon's Home would not show the follower: a post they cannot read, one
 * from an account or domain they muted or blocked, one outside the languages
 * the follow is limited to. Best-effort: a failure is logged and never fails
 * the post.
 */
export const notifyPostAlert = async ({
  database,
  status,
  currentTime = Date.now()
}: {
  database: Database
  status: Status
  currentTime?: number
}): Promise<void> => {
  try {
    if (status.type === StatusType.enum.Announce) return
    if (currentTime - status.createdAt > POST_ALERT_REAL_TIME_WINDOW_MS) return
    if (!(await isAlertablePost(database, status))) return

    const followerIds = await database.getPostAlertFollowerIds({
      targetActorId: status.actorId
    })
    const recipients = followerIds.filter((id) => id !== status.actorId)
    if (recipients.length === 0) return

    const author = await database.getActorFromId({ id: status.actorId })
    if (!author) return
    const authorDomain = author.domain?.toLowerCase() ?? hostOf(status.actorId)

    for (const recipientId of recipients) {
      const recipient = await database.getActorFromId({ id: recipientId })
      if (!recipient) continue

      // Any mute keeps the author out of Home, so out of alerts too;
      // createNotificationWithPolicy only stops mutes that hide notifications.
      const mute = await database.getMute({
        actorId: recipientId,
        targetActorId: status.actorId
      })
      if (mute) continue
      if (
        authorDomain &&
        (await database.isDomainBlockedByActor({
          actorId: recipientId,
          domain: authorDomain
        }))
      ) {
        continue
      }
      const follow = await database.getAcceptedOrRequestedFollow({
        actorId: recipientId,
        targetActorId: status.actorId
      })
      if (!follow || follow.status !== FollowStatus.enum.Accepted) continue
      if (
        follow.languages &&
        follow.languages.length > 0 &&
        status.language &&
        !follow.languages.includes(status.language)
      ) {
        continue
      }
      if (
        !(await canActorReadStatus({
          database,
          status,
          currentActor: recipient,
          isFollower: true
        }))
      ) {
        continue
      }

      const notification = await createNotificationWithPolicy(database, {
        actorId: recipientId,
        type: NotificationType.enum.status,
        sourceActorId: status.actorId,
        statusId: status.id
      })
      if (!notification || notification.filtered) continue

      sendNotificationAlerts({
        database,
        actorId: recipientId,
        sourceActorId: status.actorId,
        sourceActor: author,
        statusId: status.id,
        events: [
          {
            type: NotificationType.enum.status,
            notificationId: notification.id,
            renderEmailContent: isLocalAccountActor(recipient)
              ? async () => ({
                  recipientEmail: recipient.account.email,
                  ...buildNewPostEmail({
                    recipient,
                    actor: author,
                    status,
                    brand: await resolveActorEmailBrand(database, recipient)
                  })
                })
              : undefined
          }
        ]
      })
    }
  } catch (error) {
    logger.error({
      message: 'Failed to create post alert notifications',
      statusId: status.id,
      err: toLoggableError(error)
    })
  }
}
