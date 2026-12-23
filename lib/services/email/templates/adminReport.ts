import { getReportSummary } from '@/lib/services/admin/reportCategoryLabels'
import {
  type EmailBrand,
  brandBaseURL,
  brandHost
} from '@/lib/services/email/brand'
import { getShortName } from '@/lib/services/email/layout/actorDisplay'
import {
  button,
  headline,
  label,
  paragraph,
  typeIcon
} from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'
import type { Report } from '@/lib/types/database/operations'
import { ActorProfile, getMention } from '@/lib/types/domain/actor'

import { getEmailActorName } from './statusUrl'

export interface AdminReportEmailParams {
  /** An admin — receives this email. */
  recipient: ActorProfile
  /** Who filed the report (another server's actor for a forwarded one). */
  reporter: ActorProfile
  /** The reported account. */
  target: ActorProfile
  report: Pick<Report, 'id' | 'category' | 'comment' | 'statusIds'>
  /** The reporter's server when another server sent the report. */
  forwardedFrom?: string | null
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

/**
 * Someone filed a report (the `admin.report` notification), sent to admins.
 * On by default. Names who reported whom, the category, what came with it and
 * the reporter's comment, and links to the report in Admin › Reports.
 */
export const buildAdminReportEmail = ({
  recipient,
  reporter,
  target,
  report,
  forwardedFrom,
  brand
}: AdminReportEmailParams): RenderedEmail => {
  const targetHandle = getMention(target, true)
  const summary = getReportSummary({
    category: report.category,
    statusCount: report.statusIds.length,
    forwardedFrom
  })
  const comment = report.comment.trim()
  return renderEmail({
    brand,
    subject: `New report about ${targetHandle} in ${brandHost(brand)}`,
    preheader: `${getShortName(reporter)} reported ${targetHandle}.`,
    blocks: [
      typeIcon('admin_report', brand),
      headline([
        getEmailActorName(reporter, brand),
        ` reported ${targetHandle}`
      ]),
      paragraph(summary),
      ...(comment ? [label('Comment:'), paragraph(comment)] : []),
      button({
        label: 'Review report',
        url: `${brandBaseURL(brand)}/admin/reports/${encodeURIComponent(report.id)}`
      })
    ],
    footer: {
      kind: 'notification',
      eventLabel: 'new reports',
      handle: getMention(recipient, true)
    }
  })
}
