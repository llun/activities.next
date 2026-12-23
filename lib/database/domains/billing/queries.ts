import type { Selectable } from 'kysely'

import type {
  BillingSubscription,
  BillingSubscriptionProvider,
  BillingSubscriptionStatus,
  GetBillingSubscriptionParams,
  SaveBillingSubscriptionParams
} from '@/lib/database/domains/billing/types'
import type { Db } from '@/lib/database/kysely'
import type { BillingSubscriptions } from '@/lib/database/kysely/db'
import type { BillingInterval, BillingPlan } from '@/lib/services/billing/plans'

const toBillingSubscription = (
  row: Selectable<BillingSubscriptions>
): BillingSubscription => ({
  accountId: row.accountId,
  plan: row.plan as BillingPlan,
  billingInterval: (row.billingInterval ?? null) as BillingInterval | null,
  status: row.status as BillingSubscriptionStatus,
  provider: row.provider as BillingSubscriptionProvider,
  providerCustomerId: row.providerCustomerId ?? null,
  providerSubscriptionId: row.providerSubscriptionId ?? null,
  currentPeriodEnd: row.currentPeriodEnd ?? null,
  // SQLite hands booleans back as 0/1.
  cancelAtPeriodEnd: Boolean(row.cancelAtPeriodEnd),
  paidPeriods: row.paidPeriods,
  lapsedAt: row.lapsedAt ?? null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt
})

export const getBillingSubscription = async (
  db: Db,
  { accountId }: GetBillingSubscriptionParams
): Promise<BillingSubscription | null> => {
  const row = await db
    .selectFrom('billing_subscriptions')
    .selectAll()
    .where('accountId', '=', accountId)
    .executeTakeFirst()
  return row ? toBillingSubscription(row) : null
}

const toDate = (value: number | null | undefined) =>
  value === undefined || value === null ? value : new Date(value)

export const saveBillingSubscription = async (
  db: Db,
  {
    accountId,
    currentPeriodEnd,
    lapsedAt,
    ...params
  }: SaveBillingSubscriptionParams
): Promise<BillingSubscription> => {
  const updatedAt = new Date()
  // Kysely leaves an undefined value out of the statement, which is what keeps
  // an omitted field as it is on update.
  const values = {
    ...params,
    currentPeriodEnd: toDate(currentPeriodEnd),
    updatedAt
  }
  const canceled = params.status === 'canceled'
  const lapse = toDate(lapsedAt) ?? updatedAt
  await db
    .insertInto('billing_subscriptions')
    .values({
      accountId,
      ...values,
      lapsedAt: canceled ? lapse : null,
      createdAt: updatedAt
    })
    .onConflict((oc) =>
      oc.column('accountId').doUpdateSet((eb) => ({
        ...values,
        lapsedAt: !canceled
          ? null
          : lapsedAt === undefined
            ? eb.fn.coalesce(
                'billing_subscriptions.lapsedAt',
                'excluded.lapsedAt'
              )
            : lapse
      }))
    )
    .execute()
  const saved = await getBillingSubscription(db, { accountId })
  if (!saved) throw new Error('Billing subscription was not saved')
  return saved
}

export const billingQueries = {
  getBillingSubscription,
  saveBillingSubscription
}
