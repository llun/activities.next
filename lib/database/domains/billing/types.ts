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
  // When payment stopped: set while `status` is 'canceled', null otherwise.
  lapsedAt: number | null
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
  // Used with status 'canceled' only.
  lapsedAt?: number
}

export interface BillingDatabase {
  getBillingSubscription(
    params: GetBillingSubscriptionParams
  ): Promise<BillingSubscription | null>
  /**
   * Creates or updates the account's one subscription row. On an existing row
   * an omitted optional field keeps its value; null clears it. `lapsedAt`
   * follows the status: a canceled row keeps the time it already had (now when
   * it had none) unless one is given, and any other status clears it.
   */
  saveBillingSubscription(
    params: SaveBillingSubscriptionParams
  ): Promise<BillingSubscription>
}
