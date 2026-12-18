import { Database } from '@/lib/database/types'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildPollEndedEmail } from '@/lib/services/email/templates/poll'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { NotificationType } from '@/lib/types/database/operations'
import { StatusType } from '@/lib/types/domain/status'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getHashFromString } from '@/lib/utils/getHashFromString'

// One `poll` notification per poll per recipient: the stored groupKey names
// the poll, so a re-run of the job (a redelivery, a second schedule for the
// same deadline) finds the earlier one and adds nothing.
export const pollEndedGroupKey = (statusId: string) =>
  `poll:${getHashFromString(statusId)}`

/**
 * Creates the `poll` notification for a poll that has ended: every local
 * account that voted in it, and its author when the author is local (Mastodon's
 * PollExpirationNotifyWorker). The author is the source, so a voter's row
 * reads "A poll you voted in has ended" and the author's "Your poll has ended".
 *
 * Runs from `notifyPollEndedJob` once the deadline has passed. A poll that is
 * gone, not yet over (its deadline moved later), or already notified does
 * nothing, so the job may run more than once.
 */
export const notifyPollEnded = async ({
  database,
  statusId,
  currentTime = Date.now()
}: {
  database: Database
  statusId: string
  currentTime?: number
}): Promise<void> => {
  const status = await database.getStatus({ statusId, withReplies: false })
  if (!status || status.type !== StatusType.enum.Poll) return
  if (status.endAt > currentTime) return

  const author = await database.getActorFromId({ id: status.actorId })
  if (!author) return

  const voterIds = await database.getLocalPollVoterIds({ statusId: status.id })
  const recipientIds = [
    ...new Set([...(status.isLocalActor ? [status.actorId] : []), ...voterIds])
  ]
  const groupKey = pollEndedGroupKey(status.id)

  for (const recipientId of recipientIds) {
    const recipient = await database.getActorFromId({ id: recipientId })
    if (!recipient) continue

    const existing = await database.getNotificationsForGroupKey({
      actorId: recipientId,
      groupKey,
      includeFiltered: true,
      limit: 1
    })
    if (existing.length > 0) continue

    if (
      recipientId !== status.actorId &&
      !(await canActorReadStatus({
        database,
        status,
        currentActor: recipient
      }))
    ) {
      continue
    }

    const notification = await createNotificationWithPolicy(database, {
      actorId: recipientId,
      type: NotificationType.enum.poll,
      sourceActorId: status.actorId,
      statusId: status.id,
      groupKey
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
          type: NotificationType.enum.poll,
          notificationId: notification.id,
          emailContent: isLocalAccountActor(recipient)
            ? {
                recipientEmail: recipient.account.email,
                ...buildPollEndedEmail({
                  recipient,
                  actor: author,
                  status,
                  brand: await resolveActorEmailBrand(database, recipient)
                })
              }
            : undefined
        }
      ]
    })
  }
}
