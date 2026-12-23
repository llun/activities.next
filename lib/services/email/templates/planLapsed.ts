import type { LapseNotice } from '@/lib/database/domains/billing/types'
import { BILLING_PATH } from '@/lib/services/billing/plans'
import {
  type EmailBrand,
  brandBaseURL,
  brandHost
} from '@/lib/services/email/brand'
import {
  button,
  fallbackUrl,
  headline,
  note,
  paragraph
} from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'

export interface PlanLapsedParams {
  recipientEmail: string
  notice: LapseNotice
  /** When posting stops (epoch milliseconds). */
  readOnlyAt: number
  /** When the account is deleted (epoch milliseconds). */
  deleteAt: number
  /** The recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

const formatDay = (time: number) =>
  new Date(time).toLocaleDateString('en-GB', {
    dateStyle: 'long',
    timeZone: 'UTC'
  })

const LEAVING =
  'You can still sign in, export your data and move to another server.'

/** The plan is no longer paid: what that means now, and what comes next. */
export const buildPlanLapsedEmail = ({
  recipientEmail,
  notice,
  readOnlyAt,
  deleteAt,
  brand
}: PlanLapsedParams): RenderedEmail => {
  const host = brandHost(brand)
  const url = `${brandBaseURL(brand)}${BILLING_PATH}`
  const deleteDay = formatDay(deleteAt)
  const { subject, title, body } = {
    stopped: {
      subject: `Your ${host} plan has ended`,
      title: 'Your plan has ended',
      body: `Payment for your plan on ${host} has stopped. Nothing changes until ${formatDay(readOnlyAt)}. After that your account becomes read-only: your profile and posts stay up, but you can't post until the plan is paid again.`
    },
    read_only: {
      subject: `Your ${host} account is now read-only`,
      title: 'Your account is read-only',
      body: `Your plan on ${host} is not paid, so you can't post any more. Your profile and posts stay up. ${LEAVING}`
    },
    frozen: {
      subject: `Your ${host} account is frozen`,
      title: 'Your account is frozen',
      body: `Your plan on ${host} has not been paid for a while. ${LEAVING} Everything else is closed until the plan is paid again.`
    },
    delete_soon: {
      subject: `Your ${host} account will be deleted on ${deleteDay}`,
      title: `Your account will be deleted on ${deleteDay}`,
      body: `Your plan on ${host} is still not paid. On ${deleteDay} your profiles, posts and files are deleted for good. ${LEAVING}`
    },
    delete_final: {
      subject: `Last notice: your ${host} account will be deleted on ${deleteDay}`,
      title: `Your account will be deleted on ${deleteDay}`,
      body: `This is the last email before your account on ${host} is deleted. On ${deleteDay} your profiles, posts and files are gone for good and can't be brought back. ${LEAVING}`
    }
  }[notice]
  const isWarning = notice === 'delete_soon' || notice === 'delete_final'

  return renderEmail({
    brand,
    subject,
    preheader: isWarning
      ? `Renew your plan or export your data before ${deleteDay}.`
      : 'Renew your plan to keep posting.',
    blocks: [
      headline(title),
      paragraph(body),
      button({ label: 'Renew plan', url }),
      fallbackUrl(url),
      ...(isWarning
        ? []
        : [
            note(
              `An account that stays unpaid is deleted on ${deleteDay} (UTC). We email you twice before that.`
            )
          ])
    ],
    footer: { kind: 'account', recipientEmail }
  })
}
