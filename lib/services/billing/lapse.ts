import { getConfig } from '@/lib/config'
import {
  type BillingSubscription,
  LAPSE_NOTICES,
  type LapseNotice
} from '@/lib/database/domains/billing/types'
import type { Database } from '@/lib/database/types'
import { getServedLinkDomain } from '@/lib/services/domains/localDomains'
import { sendMail } from '@/lib/services/email'
import { resolveEmailIdentity } from '@/lib/services/email/sender'
import { buildPlanLapsedEmail } from '@/lib/services/email/templates/planLapsed'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  DAY_MS,
  LAPSE_DELETE_DAYS,
  LAPSE_FROZEN_DAYS,
  LAPSE_READ_ONLY_DAYS
} from './access'

/** How long a sign-up that was never paid for keeps its username. */
export const UNPAID_SIGN_UP_MS = 2 * DAY_MS

// How long before the deletion the two warnings about it go out, and so the
// least time an account gets after each.
const WARNING_DAYS = { delete_soon: 14, delete_final: 3 } as const

const NOTICE_DAYS: Record<LapseNotice, number> = {
  stopped: 0,
  read_only: LAPSE_READ_ONLY_DAYS,
  frozen: LAPSE_FROZEN_DAYS,
  delete_soon: LAPSE_DELETE_DAYS - WARNING_DAYS.delete_soon,
  delete_final: LAPSE_DELETE_DAYS - WARNING_DAYS.delete_final
}

export type LapseStep = LapseNotice | 'delete' | null

/**
 * What is due for a subscription whose payment stopped: the email to send, the
 * deletion, or nothing. An account is never deleted before it got both
 * warnings and the days they promise, however late the sweep ran.
 */
export const getLapseStep = (
  subscription: Pick<
    BillingSubscription,
    'lapsedAt' | 'lapseNotice' | 'updatedAt'
  >,
  now: number
): LapseStep => {
  const { lapsedAt, lapseNotice, updatedAt } = subscription
  if (lapsedAt === null) return null
  const days = (now - lapsedAt) / DAY_MS
  // At or after the notice was sent: later changes to the row only add time.
  const daysSinceNotice = (now - updatedAt) / DAY_MS
  if (lapseNotice === 'delete_final') {
    return days >= LAPSE_DELETE_DAYS &&
      daysSinceNotice >= WARNING_DAYS.delete_final
      ? 'delete'
      : null
  }
  if (lapseNotice === 'delete_soon') {
    return days >= NOTICE_DAYS.delete_final &&
      daysSinceNotice >= WARNING_DAYS.delete_soon - WARNING_DAYS.delete_final
      ? 'delete_final'
      : null
  }
  // One email for the state it is in now, not one for each it went through.
  const due = LAPSE_NOTICES.findLast(
    (notice) => notice !== 'delete_final' && days >= NOTICE_DAYS[notice]
  )
  const sent = lapseNotice === null ? -1 : LAPSE_NOTICES.indexOf(lapseNotice)
  return due && LAPSE_NOTICES.indexOf(due) > sent ? due : null
}

const sendNotice = async (
  database: Database,
  subscription: BillingSubscription,
  notice: LapseNotice,
  now: number
) => {
  const { accountId } = subscription
  const [account, [profile]] = await Promise.all([
    database.getAccountFromId({ id: accountId }),
    database.getActorsForAccount({ accountId })
  ])
  if (!account?.email) return
  // Saved first, so that two sweeps at once send one email.
  if (!(await database.saveLapseNotice({ subscription, lapseNotice: notice })))
    return
  try {
    const { brand, from } = await resolveEmailIdentity(
      database,
      // No profile left: mail from the primary domain.
      getServedLinkDomain(profile?.domain)
    )
    const lapsedAt = subscription.lapsedAt ?? now
    const warningDays =
      notice === 'delete_soon' || notice === 'delete_final'
        ? WARNING_DAYS[notice]
        : 0
    const email = buildPlanLapsedEmail({
      recipientEmail: account.email,
      notice,
      readOnlyAt: lapsedAt + LAPSE_READ_ONLY_DAYS * DAY_MS,
      deleteAt: Math.max(
        lapsedAt + LAPSE_DELETE_DAYS * DAY_MS,
        now + warningDays * DAY_MS
      ),
      brand
    })
    await sendMail({
      from,
      to: [account.email],
      subject: email.subject,
      content: { text: email.text, html: email.html }
    })
  } catch (error) {
    // Not sent: the next sweep tries again.
    await database.saveLapseNotice({
      subscription: { ...subscription, lapseNotice: notice },
      lapseNotice: subscription.lapseNotice
    })
    throw error
  }
}

const deleteAccount = async (database: Database, accountId: string) => {
  const profiles = await database.getActorsForAccount({ accountId })
  if (profiles.length === 0) {
    // Every profile is gone: the sign-in goes with the last one.
    await database.deleteAccountWithoutProfiles({ accountId })
    return
  }
  for (const profile of profiles) {
    if (profile.deletionStatus) continue
    // The deletion sweep, which runs before this one, publishes the job.
    await database.scheduleActorDeletion({
      actorId: profile.id,
      scheduledAt: new Date()
    })
  }
}

/**
 * One pass over the accounts on a plan nobody pays for: sends the emails that
 * are due, deletes the accounts whose time is up, and drops sign-ups that were
 * never paid for. A plan an admin granted never lapses.
 */
export const sweepLapsedPlans = async (
  database: Database,
  now: number = Date.now()
): Promise<void> => {
  // shortcut: every lapsed account on each pass, and no more than one email
  // or step for each; page through them if they ever number in the thousands.
  for (const subscription of await database.getLapsedBillingSubscriptions()) {
    const { accountId } = subscription
    try {
      const step = getLapseStep(subscription, now)
      if (step === 'delete') {
        await deleteAccount(database, accountId)
      } else if (step && getConfig().email) {
        await sendNotice(database, subscription, step, now)
      }
    } catch (error) {
      logger.error({
        message: 'A lapsed plan could not be handled; the next sweep retries',
        accountId,
        err: toLoggableError(error)
      })
    }
  }

  const unpaid = await database.getUnpaidSignUps({
    createdBefore: now - UNPAID_SIGN_UP_MS
  })
  for (const accountId of unpaid) {
    await database.rejectPendingAccount({ accountId })
  }
  if (unpaid.length > 0) {
    logger.info({
      message: 'Removed sign-ups that were never paid for',
      count: unpaid.length
    })
  }
}
