import type { BillingSubscription } from '@/lib/database/domains/billing/types'

/** Days after payment stopped at which each restriction starts. */
export const LAPSE_READ_ONLY_DAYS = 14
export const LAPSE_FROZEN_DAYS = 45
export const LAPSE_DELETE_DAYS = 90

export const DAY_MS = 24 * 60 * 60 * 1000

/** When an account whose payment stopped at `lapsedAt` loses what. */
export const getLapseDates = (lapsedAt: number) => ({
  readOnlyAt: lapsedAt + LAPSE_READ_ONLY_DAYS * DAY_MS,
  deleteAt: lapsedAt + LAPSE_DELETE_DAYS * DAY_MS
})

/** The web app shows only paying, exporting, moving away and signing out. */
export const isPausedAccess = (access: BillingAccess): boolean =>
  access === 'frozen' || access === 'expired'

/**
 * What an account on a plan may do:
 * - `unpaid`: signed up, never paid. Nothing but paying.
 * - `full`: paid, a charge still being retried, or a plan an admin granted.
 * - `grace`: payment stopped, nothing restricted yet.
 * - `read_only`: signs in, reads, exports, moves away and pays; posts nothing.
 * - `frozen`: as read-only; the web app shows only paying, exporting and moving.
 * - `expired`: due for deletion.
 */
export type BillingAccess =
  'unpaid' | 'full' | 'grace' | 'read_only' | 'frozen' | 'expired'

export const getBillingAccess = (
  subscription: Pick<BillingSubscription, 'status' | 'lapsedAt' | 'provider'>,
  now: number
): BillingAccess => {
  // An admin granted it: there is nothing to pay, so nothing can lapse.
  if (subscription.provider === 'manual') return 'full'
  if (subscription.status === 'pending') return 'unpaid'
  if (subscription.status !== 'canceled') return 'full'
  // `saveBillingSubscription` dates every canceled row, so null is only for the
  // type; it must not read as paid.
  if (subscription.lapsedAt === null) return 'grace'
  const days = (now - subscription.lapsedAt) / DAY_MS
  if (days < LAPSE_READ_ONLY_DAYS) return 'grace'
  if (days < LAPSE_FROZEN_DAYS) return 'read_only'
  if (days < LAPSE_DELETE_DAYS) return 'frozen'
  return 'expired'
}

/**
 * Whether the member can have more or less extra storage: only a plan that is
 * charged for and goes on can change.
 */
export const canChangeExtraStorage = (
  row: BillingSubscription | null
): row is BillingSubscription & { providerSubscriptionId: string } =>
  row?.provider === 'stripe' &&
  row.status === 'active' &&
  !row.cancelAtPeriodEnd &&
  row.providerSubscriptionId !== null
