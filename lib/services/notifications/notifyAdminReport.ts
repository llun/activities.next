import { Database } from '@/lib/database/types'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildAdminReportEmail } from '@/lib/services/email/templates/adminReport'
import { adminReportGroupKey } from '@/lib/services/notifications/adminReportGroupKey'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { NotificationType, Report } from '@/lib/types/database/operations'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase() || null
  } catch {
    return null
  }
}

/**
 * Creates the `admin_report` notification (Mastodon `admin.report`) for each
 * admin account's profile once a report is filed, here or forwarded from
 * another server, and sends its push and, unless the admin turned it off, its
 * email (on by default).
 *
 * As Mastodon's ReportService#notify_staff!, nothing is sent while another
 * unresolved report about the same account is open: the admins already have
 * one to look at. The reporter is never notified of their own report.
 * Best-effort: a failure is logged and never fails the report.
 */
export const notifyAdminReport = async ({
  database,
  report
}: {
  database: Database
  report: Report
}): Promise<void> => {
  try {
    const open = await database.getAdminReports({
      targetActorId: report.targetActorId,
      resolved: false,
      limit: 2
    })
    if (open.some((other) => other.id !== report.id)) return

    const adminIds = (await database.getAdminNotificationActorIds()).filter(
      (id) => id !== report.actorId && id !== report.targetActorId
    )
    if (adminIds.length === 0) return

    const [reporter, target] = await Promise.all([
      database.getActorFromId({ id: report.actorId }),
      database.getActorFromId({ id: report.targetActorId })
    ])
    if (!reporter || !target) return
    const forwardedFrom = reporter.privateKey
      ? null
      : (reporter.domain ?? hostOf(reporter.id))

    for (const adminId of adminIds) {
      const recipient = await database.getActorFromId({ id: adminId })
      if (!recipient) continue
      const notification = await createNotificationWithPolicy(database, {
        actorId: adminId,
        type: NotificationType.enum.admin_report,
        sourceActorId: report.actorId,
        groupKey: adminReportGroupKey(report.id)
      })
      if (!notification || notification.filtered) continue

      sendNotificationAlerts({
        database,
        actorId: adminId,
        sourceActorId: report.actorId,
        sourceActor: reporter,
        events: [
          {
            type: NotificationType.enum.admin_report,
            notificationId: notification.id,
            emailContent: isLocalAccountActor(recipient)
              ? {
                  recipientEmail: recipient.account.email,
                  ...buildAdminReportEmail({
                    recipient,
                    reporter,
                    target,
                    report,
                    forwardedFrom,
                    brand: await resolveActorEmailBrand(database, recipient)
                  })
                }
              : undefined
          }
        ]
      })
    }
  } catch (error) {
    logger.error({
      message: 'Failed to notify admins of a report',
      reportId: report.id,
      err: toLoggableError(error)
    })
  }
}
