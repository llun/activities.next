// The stored groupKey of an `admin_report` notification names its report, so
// the web row and the Mastodon entity can find it.
export const adminReportGroupKey = (reportId: string) => `report:${reportId}`

export const getReportIdFromGroupKey = (
  groupKey: string | undefined | null
): string | null =>
  groupKey?.startsWith('report:')
    ? groupKey.slice('report:'.length) || null
    : null
