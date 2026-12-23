import type { Selectable } from 'kysely'

import type {
  BillingEventStatus,
  BillingSubscription,
  BillingSubscriptionProvider,
  BillingSubscriptionStatus,
  GetBillingEventParams,
  GetBillingSubscriptionParams,
  GetOverdueSubscriptionsParams,
  GetUnpaidSignUpsParams,
  LapseNotice,
  SaveBillingEventParams,
  SaveBillingSubscriptionParams,
  SaveLapseNoticeParams
} from '@/lib/database/domains/billing/types'
import type { Db } from '@/lib/database/kysely'
import type { BillingSubscriptions } from '@/lib/database/kysely/db'
import { timestampValue } from '@/lib/database/kysely/dialect'
import { isLocalActor } from '@/lib/database/kysely/visibility/localActor'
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
  extraStorage: row.extraStorage,
  nextExtraStorage: row.nextExtraStorage,
  lapsedAt: row.lapsedAt ?? null,
  lapseNotice: (row.lapseNotice ?? null) as LapseNotice | null,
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
    updatedAt,
    ...(params.status === 'canceled' ? {} : { lapseNotice: null })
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

export const getLapsedBillingSubscriptions = async (
  db: Db
): Promise<BillingSubscription[]> => {
  const rows = await db
    .selectFrom('billing_subscriptions')
    .selectAll()
    .where('status', '=', 'canceled')
    .where('provider', '!=', 'manual')
    .where('lapsedAt', 'is not', null)
    .orderBy('lapsedAt')
    .execute()
  return rows.map(toBillingSubscription)
}

export const saveLapseNotice = async (
  db: Db,
  { subscription, lapseNotice }: SaveLapseNoticeParams
): Promise<boolean> => {
  const { accountId, lapsedAt, lapseNotice: previous } = subscription
  if (lapsedAt === null) return false
  const saved = await db
    .updateTable('billing_subscriptions')
    .set({ lapseNotice, updatedAt: new Date() })
    .where('accountId', '=', accountId)
    .where('status', '=', 'canceled')
    .where('lapsedAt', '=', timestampValue(lapsedAt))
    .where('lapseNotice', previous === null ? 'is' : '=', previous)
    .returning('accountId')
    .executeTakeFirst()
  return Boolean(saved)
}

export const getUnpaidSignUps = async (
  db: Db,
  { createdBefore }: GetUnpaidSignUpsParams
): Promise<string[]> => {
  const rows = await db
    .selectFrom('billing_subscriptions')
    .innerJoin('accounts', 'accounts.id', 'billing_subscriptions.accountId')
    .select('billing_subscriptions.accountId')
    .where('billing_subscriptions.status', '=', 'pending')
    .where('billing_subscriptions.paidPeriods', '=', 0)
    .where(
      'billing_subscriptions.createdAt',
      '<',
      timestampValue(createdBefore)
    )
    .where('accounts.approvedAt', 'is', null)
    .execute()
  return rows.map((row) => row.accountId)
}

export const getAccountIdOfProviderSubscription = async (
  db: Db,
  {
    provider,
    providerSubscriptionId
  }: {
    provider: BillingSubscriptionProvider
    providerSubscriptionId: string
  }
): Promise<string | null> => {
  const row = await db
    .selectFrom('billing_subscriptions')
    .select('accountId')
    .where('provider', '=', provider)
    .where('providerSubscriptionId', '=', providerSubscriptionId)
    .executeTakeFirst()
  return row?.accountId ?? null
}

// Plans the provider charges for, as far as this server knows.
const chargedSubscriptions = (db: Db) =>
  db
    .selectFrom('billing_subscriptions')
    .selectAll()
    .where('provider', '!=', 'manual')
    .where('providerSubscriptionId', 'is not', null)
    .where('status', 'in', ['active', 'past_due'])

export const getOverdueSubscriptions = async (
  db: Db,
  { before, limit }: GetOverdueSubscriptionsParams
): Promise<BillingSubscription[]> => {
  const rows = await chargedSubscriptions(db)
    .where('currentPeriodEnd', '<', timestampValue(before))
    .where('updatedAt', '<', timestampValue(before))
    .orderBy('updatedAt')
    .limit(limit)
    .execute()
  return rows.map(toBillingSubscription)
}

export const getSubscriptionsWithoutProfiles = async (
  db: Db,
  { limit }: { limit: number }
): Promise<BillingSubscription[]> => {
  const rows = await chargedSubscriptions(db)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('actors')
            .select('actors.id')
            .whereRef(
              'actors.accountId',
              '=',
              'billing_subscriptions.accountId'
            )
            .where(isLocalActor)
        )
      )
    )
    .orderBy('updatedAt')
    .limit(limit)
    .execute()
  return rows.map(toBillingSubscription)
}

export const getBillingEventStatus = async (
  db: Db,
  { provider, eventId }: GetBillingEventParams
): Promise<BillingEventStatus | null> => {
  const row = await db
    .selectFrom('billing_events')
    .select('status')
    .where('provider', '=', provider)
    .where('eventId', '=', eventId)
    .executeTakeFirst()
  return (row?.status as BillingEventStatus | undefined) ?? null
}

export const saveBillingEvent = async (
  db: Db,
  {
    provider,
    eventId,
    type,
    status,
    accountId = null,
    error = null
  }: SaveBillingEventParams
): Promise<void> => {
  const updatedAt = new Date()
  const values = { status, accountId, error, updatedAt }
  await db
    .insertInto('billing_events')
    .values({ provider, eventId, type, ...values, createdAt: updatedAt })
    .onConflict((oc) => oc.columns(['provider', 'eventId']).doUpdateSet(values))
    .execute()
}

export const billingQueries = {
  getBillingSubscription,
  saveBillingSubscription,
  getLapsedBillingSubscriptions,
  saveLapseNotice,
  getUnpaidSignUps,
  getAccountIdOfProviderSubscription,
  getOverdueSubscriptions,
  getSubscriptionsWithoutProfiles,
  getBillingEventStatus,
  saveBillingEvent
}
