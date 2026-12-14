import type { ReportCategory } from '@/lib/client'
import type { AdminReport } from '@/lib/types/mastodon/admin/report'

// The words a report category is shown in; the stored value stays the
// Mastodon key.
export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  spam: 'Spam',
  legal: 'Legal',
  violation: 'Rule violation',
  other: 'Other'
}

// A profile on a report as its @handle: `@name` on this server's own host,
// `@name@domain` elsewhere.
export const reportHandle = (account: AdminReport['account']) =>
  account.domain
    ? `@${account.username}@${account.domain}`
    : `@${account.username}`
