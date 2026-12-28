import { getConfig } from '@/lib/config'
import { Database } from '@/lib/database/types'
import { getLocalDomainScope } from '@/lib/services/domains/localScope'
import { sendMail } from '@/lib/services/email'
import { resolveMemberEmailIdentity } from '@/lib/services/email/sender'
import { RenderedEmail } from '@/lib/services/email/types'
import { isActorConfirmationPending } from '@/lib/services/guards/accountState'
import { NotificationType } from '@/lib/types/database/operations'
import { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { shouldSendEmailForNotification } from './emailNotificationSettings'
import { sendPushNotification } from './pushNotification'
import { shouldSendPushForNotification } from './pushNotificationSettings'

/**
 * A rendered template plus its destination. Defined in terms of
 * {@link RenderedEmail} so a call site can spread a `build*Email()` result
 * straight in, and so the two stay in step if the template contract changes.
 */
export type EmailContent = RenderedEmail & {
  recipientEmail: string
}

export interface NotificationEvent {
  type: NotificationType
  emailContent?: EmailContent
  // Renders the email instead of `emailContent`, called only once the
  // recipient's settings say this email goes out, so a caller notifying many
  // recipients renders only the emails it sends.
  renderEmailContent?: () => Promise<EmailContent | undefined>
  // The id of the persisted notification record this event corresponds to.
  // Forwarded into the Mastodon Web Push payload as `notification_id` so native
  // clients can fetch the full notification via `GET /api/v1/notifications/:id`.
  notificationId?: string
}

export interface SendNotificationAlertsParams {
  database: Database
  actorId: string
  sourceActorId: string
  sourceActor?: Actor
  statusId?: string
  events: NotificationEvent[]
}

// The From for mail to `actorId`: their domain's name on the shared mailbox.
// A missing actor or a domain this server does not serve sends as the primary.
// A failed lookup must not drop the email: it goes out as the primary's, unless
// this server has a paid domain, whose members must not get mail from the
// primary; then the answer is null and the email is not sent. It is null too for
// an address nobody has confirmed: whoever signed up may not own it.
const resolveRecipientSender = async (database: Database, actorId: string) => {
  try {
    const recipient = await database.getActorFromId({ id: actorId })
    if (recipient && isActorConfirmationPending(recipient)) return null
    const { from } = await resolveMemberEmailIdentity(
      database,
      recipient?.domain
    )
    return from
  } catch (error) {
    const hasPaidDomains = await getLocalDomainScope(database, null).then(
      Boolean,
      () => true
    )
    if (hasPaidDomains) {
      logger.error({
        message: 'Notification email not sent: its sender cannot be resolved',
        actorId,
        err: toLoggableError(error)
      })
      return null
    }
    logger.warn({
      message: 'Failed to resolve notification email sender, using primary',
      err: toLoggableError(error)
    })
    return getConfig().email?.serviceFromAddress ?? ''
  }
}

/**
 * Dispatch notification alerts across all delivery channels.
 *
 * Callers provide one or more {@link NotificationEvent} items in priority
 * order.  The function fans out to every configured channel:
 *
 * - **Push** – tries events in priority order, sends one browser push for the
 *   first event whose push setting is enabled.  This avoids duplicate pop-ups
 *   while still falling back (e.g. reply disabled → try mention).
 * - **Email** – one email per event that carries {@link EmailContent}.
 * - *(future: phone, SMS, webhook …)*
 *
 * All delivery is fire-and-forget so it never blocks the caller.
 */
export const sendNotificationAlerts = (
  params: SendNotificationAlertsParams
): void => {
  const { database, actorId, sourceActorId, statusId, events } = params
  if (events.length === 0) return

  const resolveSourceActor = async (): Promise<Actor | undefined> => {
    if (params.sourceActor) return params.sourceActor
    return (await database.getActorFromId({ id: sourceActorId })) ?? undefined
  }

  // --- Push notification ---
  // Try events in priority order; send for the first type the user has enabled.
  resolveSourceActor()
    .then(async (sourceActor) => {
      if (!sourceActor) return
      for (const event of events) {
        const shouldSend = await shouldSendPushForNotification(
          database,
          actorId,
          event.type
        )
        if (shouldSend) {
          await sendPushNotification({
            database,
            actorId,
            type: event.type,
            sourceActor,
            statusId,
            notificationId: event.notificationId,
            skipSettingsCheck: true
          })
          return
        }
      }
    })
    .catch((error) =>
      logger.error({
        message: 'Failed to send push notification',
        err: toLoggableError(error)
      })
    )

  // --- Email notifications (one per event that has emailContent) ---
  const config = getConfig()
  if (config.email) {
    for (const event of events) {
      if (!event.emailContent && !event.renderEmailContent) continue
      const { emailContent: readyEmailContent, renderEmailContent } = event
      shouldSendEmailForNotification(database, actorId, event.type)
        .then(async (shouldSend) => {
          if (!shouldSend) return
          const emailContent =
            readyEmailContent ?? (await renderEmailContent?.())
          if (!emailContent) return
          // Sent under the recipient actor's domain, the one the body names.
          const from = await resolveRecipientSender(database, actorId)
          if (from === null) return
          return sendMail({
            from,
            to: [emailContent.recipientEmail],
            subject: emailContent.subject,
            content: {
              text: emailContent.text,
              html: emailContent.html
            }
          })
        })
        .catch((error) =>
          logger.error({
            message: `Failed to send ${event.type} notification email`,
            err: toLoggableError(error)
          })
        )
    }
  }

  // --- Future channels (phone, SMS, webhook, …) can be added here ---
}
