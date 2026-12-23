// Parameter and result types of the billing domain.
import type { BillingInterval, BillingPlan } from '@/lib/services/billing/plans'

// - 'pending': signed up, first payment not made yet;
// - 'active': paid, or granted by an admin;
// - 'past_due': a renewal failed and the provider is still retrying it;
// - 'canceled': payment stopped.
export type BillingSubscriptionStatus =
  'pending' | 'active' | 'past_due' | 'canceled'

// 'manual' is a plan an admin granted: nothing is charged and it never lapses.
export type BillingSubscriptionProvider = 'stripe' | 'manual'

// The emails an account gets after its payment stopped, in the order they are
// sent (lib/services/billing/lapse.ts).
export const LAPSE_NOTICES = [
  'stopped',
  'read_only',
  'frozen',
  'delete_soon',
  'delete_final'
] as const
export type LapseNotice = (typeof LAPSE_NOTICES)[number]

// The account's row of `billing_subscriptions`. Times are epoch milliseconds
// whatever the backend stores.
export type BillingSubscription = {
  accountId: string
  plan: BillingPlan
  billingInterval: BillingInterval | null
  status: BillingSubscriptionStatus
  provider: BillingSubscriptionProvider
  providerCustomerId: string | null
  providerSubscriptionId: string | null
  currentPeriodEnd: number | null
  cancelAtPeriodEnd: boolean
  // How many periods were paid for.
  paidPeriods: number
  // Steps of extra storage (lib/services/billing/plans.ts): what the account
  // has now, and what the next period is paid for. They differ after a member
  // asked for less, which counts from the next period on.
  extraStorage: number
  nextExtraStorage: number
  // When payment stopped: set while `status` is 'canceled', null otherwise.
  lapsedAt: number | null
  // The newest email sent about the lapse; null while `lapsedAt` is.
  lapseNotice: LapseNotice | null
  createdAt: number
  updatedAt: number
}

export type GetBillingSubscriptionParams = { accountId: string }

export type SaveBillingSubscriptionParams = {
  accountId: string
  plan: BillingPlan
  billingInterval?: BillingInterval | null
  status: BillingSubscriptionStatus
  provider: BillingSubscriptionProvider
  providerCustomerId?: string | null
  providerSubscriptionId?: string | null
  currentPeriodEnd?: number | null
  cancelAtPeriodEnd?: boolean
  paidPeriods?: number
  extraStorage?: number
  nextExtraStorage?: number
  // Used with status 'canceled' only.
  lapsedAt?: number
}

export type SaveLapseNoticeParams = {
  // The row as it was read: the notice is saved only if the lapse and the
  // newest notice are still the same.
  subscription: Pick<
    BillingSubscription,
    'accountId' | 'lapsedAt' | 'lapseNotice'
  >
  lapseNotice: LapseNotice | null
}

export type GetUnpaidSignUpsParams = { createdBefore: number }

export type GetOverdueSubscriptionsParams = {
  // Neither renewed nor changed since then.
  before: number
  limit: number
}

// - 'received': being worked on, or the work was cut off;
// - 'done': applied, or nothing to apply;
// - 'failed': `error` says why; the provider sends it again.
export type BillingEventStatus = 'received' | 'done' | 'failed'

export type SaveBillingEventParams = {
  provider: BillingSubscriptionProvider
  eventId: string
  type: string
  status: BillingEventStatus
  accountId?: string | null
  error?: string | null
}

export type GetBillingEventParams = Pick<
  SaveBillingEventParams,
  'provider' | 'eventId'
>

export interface BillingDatabase {
  getBillingSubscription(
    params: GetBillingSubscriptionParams
  ): Promise<BillingSubscription | null>
  /**
   * Creates or updates the account's one subscription row. On an existing row
   * an omitted optional field keeps its value; null clears it. `lapsedAt`
   * follows the status: a canceled row keeps the time it already had (now when
   * it had none) unless one is given, and any other status clears it along
   * with `lapseNotice`.
   */
  saveBillingSubscription(
    params: SaveBillingSubscriptionParams
  ): Promise<BillingSubscription>
  /** Every subscription whose payment stopped, except plans an admin granted. */
  getLapsedBillingSubscriptions(): Promise<BillingSubscription[]>
  /** False when somebody else changed the row in between. */
  saveLapseNotice(params: SaveLapseNoticeParams): Promise<boolean>
  /** The account a provider's subscription belongs to; null when none does. */
  getAccountIdOfProviderSubscription(params: {
    provider: BillingSubscriptionProvider
    providerSubscriptionId: string
  }): Promise<string | null>
  /** Charged plans whose paid time ended without word from the provider. */
  getOverdueSubscriptions(
    params: GetOverdueSubscriptionsParams
  ): Promise<BillingSubscription[]>
  /** Charged plans of accounts whose last profile is gone. */
  getSubscriptionsWithoutProfiles(params: {
    limit: number
  }): Promise<BillingSubscription[]>
  /** What became of a provider event; null when it never arrived. */
  getBillingEventStatus(
    params: GetBillingEventParams
  ): Promise<BillingEventStatus | null>
  /** Writes down a provider event, or what became of one received before. */
  saveBillingEvent(params: SaveBillingEventParams): Promise<void>
  /** Accounts that signed up for a plan and never paid for it. */
  getUnpaidSignUps(params: GetUnpaidSignUpsParams): Promise<string[]>
}
