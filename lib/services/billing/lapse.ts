import { getConfig } from '@/lib/config'
import { getBillingConfig } from '@/lib/config/billing'
import {
  type BillingSubscription,
  LAPSE_NOTICES,
  type LapseNotice
} from '@/lib/database/domains/billing/types'
import type { Database } from '@/lib/database/types'
import { sendMail } from '@/lib/services/email'
import { resolveMemberEmailIdentity } from '@/lib/services/email/sender'
import { buildPlanLapsedEmail } from '@/lib/services/email/templates/planLapsed'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  DAY_MS,
  LAPSE_DELETE_DAYS,
  LAPSE_FROZEN_DAYS,
  LAPSE_READ_ONLY_DAYS
} from './access'
import { withBillingLock } from './lock'
import {
  endStripeSubscription,
  recoverStripeSubscription,
  syncStripeSubscription
} from './stripe/syncSubscription'

/** How long a sign-up that was never paid for keeps its username. */
export const UNPAID_SIGN_UP_MS = 2 * DAY_MS

// Each is a few requests to Stripe, and the sweep shares its time.
const MAX_OVERDUE_PER_SWEEP = 20
const MAX_ASKING_MS = 10_000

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
  const { brand, from } = await resolveMemberEmailIdentity(
    database,
    // Without a profile left, the domain they signed up on.
    profile?.domain ?? account.signUpDomain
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
  // Saved last: a warning sent twice is better than one that was never sent,
  // after which the account would be deleted.
  if (
    !(await database.saveLapseNotice({ subscription, lapseNotice: notice }))
  ) {
    logger.warn({
      message: 'A lapse notice went out for a plan that changed meanwhile',
      accountId,
      notice
    })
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

const takeLapseStep = async (
  database: Database,
  accountId: string,
  now: number
) => {
  // Read again: it may have been paid since the sweep began.
  const subscription = await database.getBillingSubscription({ accountId })
  if (!subscription || subscription.provider === 'manual') return
  const step = getLapseStep(subscription, now)
  if (step === 'delete') {
    await deleteAccount(database, accountId)
  } else if (step && getConfig().email) {
    await sendNotice(database, subscription, step, now)
  }
}

const removeUnpaidSignUp = async (database: Database, accountId: string) => {
  const subscription = await database.getBillingSubscription({ accountId })
  if (subscription?.status !== 'pending' || subscription.paidPeriods > 0) return
  if (await database.rejectPendingAccount({ accountId })) {
    logger.info({
      message: 'Removed a sign-up that was never paid for',
      accountId
    })
  }
}

type Handle = (accountId: string, step: () => Promise<unknown>) => Promise<void>

// The plans Stripe charges for: a renewal or an end this server was never told
// about, and the ones nobody can use any more.
const askAboutCharges = async (
  database: Database,
  now: number,
  handle: Handle
) => {
  const [overdue, unused] = await Promise.all([
    database.getOverdueSubscriptions({
      before: now - DAY_MS,
      limit: MAX_OVERDUE_PER_SWEEP
    }),
    database.getSubscriptionsWithoutProfiles()
  ])
  if (overdue.length + unused.length === 0) return
  if (!getBillingConfig().secretKey) {
    logger.error({
      message: 'Accounts are on paid plans, but no Stripe key is set',
      accounts: overdue.length + unused.length
    })
    return
  }
  // A Stripe that hardly answers must not keep the rest of the sweep waiting.
  const stopAt = performance.now() + MAX_ASKING_MS
  for (const subscription of unused) {
    if (performance.now() > stopAt) return
    const { accountId, providerSubscriptionId } = subscription
    await handle(accountId, () =>
      endStripeSubscription(database, accountId, providerSubscriptionId!)
    )
  }
  for (const { accountId, providerSubscriptionId } of overdue) {
    if (performance.now() > stopAt) return
    await handle(accountId, async () => {
      const id = providerSubscriptionId!
      if (await syncStripeSubscription(database, id)) return
      // The keys changed, or it is a leftover of trying things out: a person
      // has to decide what the account keeps.
      logger.error({
        message: 'Stripe does not know the subscription of a paid account',
        accountId,
        subscriptionId: id
      })
      await database.saveBillingEvent({
        provider: 'stripe',
        eventId: `unknown-${id}`,
        type: 'subscription.unknown',
        status: 'failed',
        accountId,
        error: 'Stripe does not know this subscription'
      })
      // Asked again in a day, after the others had their turn.
      await withBillingLock(database, accountId, async () => {
        const row = await database.getBillingSubscription({ accountId })
        if (row?.providerSubscriptionId !== id) return
        const { plan, status, provider, currentPeriodEnd } = row
        await database.saveBillingSubscription({
          accountId,
          plan,
          status,
          provider,
          currentPeriodEnd
        })
      })
    })
  }
}

/**
 * One pass over the accounts on a plan nobody pays for: sends the emails that
 * are due, deletes the accounts whose time is up, and drops sign-ups that were
 * never paid for. A plan an admin granted never lapses. Before anything is
 * deleted Stripe is asked whether there is a payment this server missed; when
 * Stripe does not answer, nothing is.
 */
export const sweepLapsedPlans = async (
  database: Database,
  now: number = Date.now()
): Promise<void> => {
  const handle: Handle = async (accountId, step) => {
    try {
      await step()
    } catch (error) {
      logger.error({
        message: 'A plan could not be looked after; the next sweep retries',
        accountId,
        err: toLoggableError(error)
      })
    }
  }

  await askAboutCharges(database, now, handle)

  // shortcut: every lapsed account on each pass, and no more than one email
  // or step for each; page through them if they ever number in the thousands.
  for (const subscription of await database.getLapsedBillingSubscriptions()) {
    const step = getLapseStep(subscription, now)
    if (!step) continue
    const { accountId } = subscription
    await handle(accountId, async () => {
      if (
        step === 'delete' &&
        (await recoverStripeSubscription(database, accountId))
      ) {
        return
      }
      await withBillingLock(database, accountId, () =>
        takeLapseStep(database, accountId, now)
      )
    })
  }
  const unpaid = await database.getUnpaidSignUps({
    createdBefore: now - UNPAID_SIGN_UP_MS
  })
  for (const accountId of unpaid) {
    await handle(accountId, async () => {
      if (await recoverStripeSubscription(database, accountId)) return
      await withBillingLock(database, accountId, () =>
        removeUnpaidSignUp(database, accountId)
      )
    })
  }
}
