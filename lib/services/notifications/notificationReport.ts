import { Database } from '@/lib/database/types'
import { serializeReportEntity } from '@/lib/services/reports/serializeReportEntity'

export type NotificationReportEntity = ReturnType<typeof serializeReportEntity>

// The Report an `admin.report` notification (v1) or group (v2) carries, as
// Mastodon's does. Undefined when the report or its target is gone.
export const resolveNotificationReport = async (
  database: Database,
  reportId: string | null | undefined
): Promise<NotificationReportEntity | undefined> => {
  if (!reportId) return undefined
  const report = await database.getReportById({ reportId })
  if (!report) return undefined
  const targetAccount = await database.getMastodonActorFromId({
    id: report.targetActorId,
    signedIn: true
  })
  if (!targetAccount) return undefined
  const statusPublicIds = await database.getStatusPublicIds({
    statusIds: report.statusIds
  })
  return serializeReportEntity({ report, targetAccount, statusPublicIds })
}
