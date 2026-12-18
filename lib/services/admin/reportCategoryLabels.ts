import type { ReportCategory } from '@/lib/database/domains/report/types'

// The words a report category is shown in, on the admin pages, the
// `admin.report` notification row and its email; the stored value stays the
// Mastodon key.
export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  spam: 'Spam',
  legal: 'Legal',
  violation: 'Rule violation',
  other: 'Other'
}

/**
 * The one-line summary of a report under its headline: "Spam · 2 posts
 * attached · forwarded from junk.example". `forwardedFrom` is the reporter's
 * server when another server sent the report.
 */
export const getReportSummary = ({
  category,
  statusCount,
  forwardedFrom
}: {
  category: ReportCategory
  statusCount: number
  forwardedFrom?: string | null
}): string =>
  [
    REPORT_CATEGORY_LABELS[category],
    statusCount > 0
      ? `${statusCount} ${statusCount === 1 ? 'post' : 'posts'} attached`
      : null,
    forwardedFrom ? `forwarded from ${forwardedFrom}` : null
  ]
    .filter(Boolean)
    .join(' · ')
