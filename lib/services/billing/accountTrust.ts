import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'

import type { BillingPlan } from './plans'
import { NEW_ACCOUNT_POSTS, type TrustLevel, getTrustLevel } from './trustLevel'

/**
 * The plan of the account behind `actor` and how far it is trusted; null when
 * it is on no plan, after one read.
 */
export const getAccountTrust = async (
  database: Database,
  actor: Actor,
  now: number = Date.now()
): Promise<{ plan: BillingPlan; trustLevel: TrustLevel } | null> => {
  const { account } = actor
  if (!account) return null
  const subscription = await database.getBillingSubscription({
    accountId: account.id
  })
  if (!subscription) return null

  const [postCount, sanctionedAt] = await Promise.all([
    database.countActorPosts({ actorId: actor.id, limit: NEW_ACCOUNT_POSTS }),
    database.getLatestSanctionAt({ accountId: account.id })
  ])
  return {
    plan: subscription.plan,
    trustLevel: getTrustLevel(
      {
        accountCreatedAt: account.createdAt,
        emailVerified: account.emailVerified,
        postCount,
        paidPeriods: subscription.paidPeriods,
        sanctionedAt
      },
      now
    )
  }
}
