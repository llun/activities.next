import type { Database } from '@/lib/database/types'

import { type BillingAccess, getBillingAccess } from './access'
import {
  type BillingPlan,
  EXTRA_STORAGE_STEP_BYTES,
  PLAN_LIMITS,
  type PlanLimits
} from './plans'

/**
 * What an account's plan gives it. An account with no plan (every account on
 * a server that sells none, and accounts that signed up on a free domain) has
 * `plan` and `limits` null: the server's own limits apply, as before.
 */
export type AccountEntitlements =
  | { plan: null; limits: null; access: 'full' }
  | { plan: BillingPlan; limits: PlanLimits; access: BillingAccess }

export const getAccountEntitlements = async (
  database: Pick<Database, 'getBillingSubscription'>,
  accountId: string,
  now: number = Date.now()
): Promise<AccountEntitlements> => {
  const subscription = await database.getBillingSubscription({ accountId })
  if (!subscription) return { plan: null, limits: null, access: 'full' }
  const limits = PLAN_LIMITS[subscription.plan]
  return {
    plan: subscription.plan,
    limits: {
      ...limits,
      storageBytes:
        limits.storageBytes +
        subscription.extraStorage * EXTRA_STORAGE_STEP_BYTES
    },
    access: getBillingAccess(subscription, now)
  }
}
