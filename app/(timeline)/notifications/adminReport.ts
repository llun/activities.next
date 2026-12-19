import type { Database } from '@/lib/database/types'
import { getReportSummary } from '@/lib/services/admin/reportCategoryLabels'
import { getReportIdFromGroupKey } from '@/lib/services/notifications/adminReportGroupKey'
import type { GroupedNotification } from '@/lib/services/notifications/groupNotifications'

// What an `admin_report` row shows besides the reporter: who was reported,
// the one-line summary and where the report is reviewed.
export interface AdminReportNotice {
  href: string
  targetHandle: string
  summary: string
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase() || null
  } catch {
    return null
  }
}

// `isAdmin` is the viewer's role now, not when the row was made: an account
// that is no longer an admin keeps the row but not the report's details.
export const resolveAdminReport = async (
  database: Database,
  notification: Pick<GroupedNotification, 'type' | 'groupKey'>,
  isAdmin: boolean
): Promise<AdminReportNotice | undefined> => {
  if (notification.type !== 'admin_report' || !isAdmin) return undefined
  const reportId = getReportIdFromGroupKey(notification.groupKey)
  if (!reportId) return undefined
  const report = await database.getReportById({ reportId })
  if (!report) return undefined
  const [reporter, target] = await Promise.all([
    database.getActorFromId({ id: report.actorId }),
    database.getActorFromId({ id: report.targetActorId })
  ])
  const targetDomain = target?.domain ?? hostOf(report.targetActorId)
  const targetHandle = target
    ? `@${target.username}${targetDomain ? `@${targetDomain}` : ''}`
    : report.targetActorId
  const forwardedFrom =
    reporter && !reporter.privateKey
      ? (reporter.domain ?? hostOf(reporter.id))
      : null
  return {
    href: `/admin/reports/${encodeURIComponent(report.id)}`,
    targetHandle,
    summary: getReportSummary({
      category: report.category,
      statusCount: report.statusIds.length,
      forwardedFrom
    })
  }
}
