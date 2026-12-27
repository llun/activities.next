import { getBillingConfig } from '@/lib/config/billing'
import type { Database } from '@/lib/database/types'

import { type BillingAccess, getBillingAccess } from './access'
import { type BillingPlan, PLAN_LIMITS, type PlanLimits } from './plans'

export type AccountLimits = PlanLimits & {
  /** Null while the plan's storage is not set: the server's quota applies. */
  storageBytes: number | null
  /** What was bought on top of it. */
  extraStorageBytes: number
}

/**
 * What an account's plan gives it. An account with no plan (every account on
 * a server that sells none, and accounts that signed up on a free domain) has
 * `plan` and `limits` null: the server's own limits apply, as before.
 */
export type AccountEntitlements =
  | { plan: null; limits: null; access: 'full' }
  | { plan: BillingPlan; limits: AccountLimits; access: BillingAccess }

export const getAccountEntitlements = async (
  database: Pick<Database, 'getBillingSubscription'>,
  accountId: string,
  now: number = Date.now()
): Promise<AccountEntitlements> => {
  const subscription = await database.getBillingSubscription({ accountId })
  if (!subscription) return { plan: null, limits: null, access: 'full' }
  const { storageBytes, extraStorageStepBytes } = getBillingConfig()
  return {
    plan: subscription.plan,
    limits: {
      ...PLAN_LIMITS[subscription.plan],
      storageBytes: storageBytes[subscription.plan],
      extraStorageBytes:
        subscription.extraStorage * (extraStorageStepBytes ?? 0)
    },
    access: getBillingAccess(subscription, now)
  }
}
