import type { AdminReport } from '@/lib/types/mastodon/admin/report'

export { REPORT_CATEGORY_LABELS } from '@/lib/services/admin/reportCategoryLabels'

// A profile on a report as its @handle: `@name` on this server's own host,
// `@name@domain` elsewhere.
export const reportHandle = (account: AdminReport['account']) =>
  account.domain
    ? `@${account.username}@${account.domain}`
    : `@${account.username}`
