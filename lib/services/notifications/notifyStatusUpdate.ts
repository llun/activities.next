import { Database } from '@/lib/database/types'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildPostEditedEmail } from '@/lib/services/email/templates/update'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { isSourceDomainBlocked } from '@/lib/services/notifications/isSourceDomainBlocked'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { NotificationType } from '@/lib/types/database/operations'
import { Actor } from '@/lib/types/domain/actor'
import { StatusType } from '@/lib/types/domain/status'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Creates the `update` notification ("<Name> edited a post you reposted") for
 * every local account that reposted `statusId`, as Mastodon's
 * FanOutOnWriteService#notify_about_update! does, and sends its push and,
 * when the member turned it on, its email.
 *
 * Called after a real content edit, local or from the inbox: a metadata-only
 * Update (policy, a quote stamp, a tally refresh) notifies no one. The
 * author's own repost is skipped, and so is a reposter who can no longer read
 * the post or who blocked the author's domain without following the author. Best-effort: a failure is logged and never fails the edit.
 */
export const notifyStatusUpdate = async ({
  database,
  statusId,
  sourceActor
}: {
  database: Database
  statusId: string
  sourceActor?: Actor
}): Promise<void> => {
  try {
    const status = await database.getStatus({ statusId, withReplies: false })
    if (!status || status.type === StatusType.enum.Announce) return

    const reposterIds = (
      await database.getLocalReblogActorIds({ statusId: status.id })
    ).filter((id) => id !== status.actorId)
    if (reposterIds.length === 0) return

    const author =
      sourceActor ?? (await database.getActorFromId({ id: status.actorId }))
    if (!author) return

    for (const reposterId of reposterIds) {
      const recipient = await database.getActorFromId({ id: reposterId })
      if (!recipient) continue
      if (
        !(await canActorReadStatus({
          database,
          status,
          currentActor: recipient
        })) ||
        (await isSourceDomainBlocked(database, {
          recipientId: reposterId,
          sourceActorId: status.actorId,
          sourceDomain: author.domain
        }))
      ) {
        continue
      }

      const notification = await createNotificationWithPolicy(database, {
        actorId: reposterId,
        type: NotificationType.enum.update,
        sourceActorId: status.actorId,
        statusId: status.id
      })
      if (!notification || notification.filtered) continue

      sendNotificationAlerts({
        database,
        actorId: reposterId,
        sourceActorId: status.actorId,
        sourceActor: author,
        statusId: status.id,
        events: [
          {
            type: NotificationType.enum.update,
            notificationId: notification.id,
            renderEmailContent: isLocalAccountActor(recipient)
              ? async () => ({
                  recipientEmail: recipient.account.email,
                  ...buildPostEditedEmail({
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
      message: 'Failed to create edit notifications for reposters',
      statusId,
      err: toLoggableError(error)
    })
  }
}
