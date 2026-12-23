import { cache } from 'react'

import type { BillingSubscription } from '@/lib/database/domains/billing/types'
import type { Database } from '@/lib/database/types'

import { type BillingAccess, getBillingAccess } from './access'

export type AccountPlan = BillingSubscription & { access: BillingAccess }

/**
 * The plan of the signed-in account for the pages it sees, null for an account
 * without one. Read once per request, since the layout, the section and the
 * page all ask.
 */
export const getAccountPlan = cache(
  async (
    database: Pick<Database, 'getBillingSubscription'>,
    accountId: string
  ): Promise<AccountPlan | null> => {
    const subscription = await database.getBillingSubscription({ accountId })
    return (
      subscription && {
        ...subscription,
        access: getBillingAccess(subscription, Date.now())
      }
    )
  }
)
