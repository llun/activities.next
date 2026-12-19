import { Database } from '@/lib/database/types'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildPollEndedEmail } from '@/lib/services/email/templates/poll'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { isSourceDomainBlocked } from '@/lib/services/notifications/isSourceDomainBlocked'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { NotificationType } from '@/lib/types/database/operations'
import { StatusType } from '@/lib/types/domain/status'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getHashFromString } from '@/lib/utils/getHashFromString'

// One `poll` notification per poll per recipient: the stored groupKey names
// the poll, so a re-run of the job finds the earlier one and adds nothing.
export const pollEndedGroupKey = (statusId: string) =>
  `poll:${getHashFromString(statusId)}`

/**
 * Creates the `poll` notification for a poll that has ended: every local
 * account that voted in it, and its author when the author is local (Mastodon's
 * PollExpirationNotifyWorker). The author is the source, so a voter's row
 * reads "A poll you voted in has ended" and the author's "Your poll has ended".
 * A voter who cannot read the poll, or who blocked the author's domain without
 * following the author, is skipped.
 *
 * Runs from `notifyPollEndedJob` once the deadline has passed. `endAt` is the
 * deadline the job was queued for: a run for a deadline the poll no longer has
 * (it moved, and the run queued for the new one notifies) does nothing, so a
 * moved deadline never notifies twice, even after a recipient dismissed the
 * first. A poll that is gone, not yet over, or already notified does nothing.
 */
export const notifyPollEnded = async ({
  database,
  statusId,
  endAt,
  currentTime = Date.now()
}: {
  database: Database
  statusId: string
  endAt: number
  currentTime?: number
}): Promise<void> => {
  const status = await database.getStatus({ statusId, withReplies: false })
  if (!status || status.type !== StatusType.enum.Poll) return
  if (status.endAt !== endAt || status.endAt > currentTime) return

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
      (!(await canActorReadStatus({
        database,
        status,
        currentActor: recipient
      })) ||
        (await isSourceDomainBlocked(database, {
          recipientId,
          sourceActorId: status.actorId,
          sourceDomain: author.domain
        })))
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
          renderEmailContent: isLocalAccountActor(recipient)
            ? async () => ({
                recipientEmail: recipient.account.email,
                ...buildPollEndedEmail({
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
}
