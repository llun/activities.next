import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds the storage behind paid plans (off unless an admin sets them up):
// - `billing_subscriptions`: the plan an account is on, one row per account. An
//   account without a row has no plan and is not limited by one. `provider` is
//   the payment provider, or `manual` for a plan an admin granted. `lapsedAt`
//   is when payment stopped; how far the account is then restricted is worked
//   out from it (lib/services/billing/access.ts), never stored. `eventAt` is
//   for the provider's time of the newest event applied, to tell an older event
//   that arrives late, and `lapseNotice` for the last lapse email sent.
// - `billing_events`: every provider event received, keyed by the provider's
//   own event id so a redelivery is applied once.
// - `domains.signupPlan`: the plan a new account on the domain has to pay for;
//   null keeps sign-ups there free.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const timestampType =
    db.getExecutor().adapter instanceof SqliteAdapter
      ? 'datetime'
      : 'timestamptz'

  await db.schema
    .createTable('billing_subscriptions')
    .ifNotExists()
    .addColumn('accountId', 'varchar(255)', (col) =>
      col.primaryKey().references('accounts.id').onDelete('cascade')
    )
    .addColumn('plan', 'varchar(32)', (col) => col.notNull())
    .addColumn('billingInterval', 'varchar(16)')
    .addColumn('status', 'varchar(32)', (col) => col.notNull())
    .addColumn('provider', 'varchar(32)', (col) => col.notNull())
    .addColumn('providerCustomerId', 'varchar(255)')
    .addColumn('providerSubscriptionId', 'varchar(255)')
    .addColumn('currentPeriodEnd', timestampType)
    .addColumn('cancelAtPeriodEnd', 'boolean', (col) =>
      col.notNull().defaultTo(false)
    )
    .addColumn('paidPeriods', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('lapsedAt', timestampType)
    .addColumn('lapseNotice', 'varchar(32)')
    .addColumn('eventAt', timestampType)
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()

  await db.schema
    .createIndex('billing_subscriptions_provider_subscription_unique')
    .ifNotExists()
    .unique()
    .on('billing_subscriptions')
    .columns(['provider', 'providerSubscriptionId'])
    .execute()

  await db.schema
    .createIndex('billing_subscriptions_lapsed_at_idx')
    .ifNotExists()
    .on('billing_subscriptions')
    .column('lapsedAt')
    .execute()

  await db.schema
    .createTable('billing_events')
    .ifNotExists()
    .addColumn('provider', 'varchar(32)', (col) => col.notNull())
    .addColumn('eventId', 'varchar(255)', (col) => col.notNull())
    .addColumn('type', 'varchar(128)', (col) => col.notNull())
    .addColumn('status', 'varchar(16)', (col) => col.notNull())
    .addColumn('accountId', 'varchar(255)')
    .addColumn('error', 'text')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addPrimaryKeyConstraint('billing_events_pkey', ['provider', 'eventId'])
    .execute()

  await db.schema
    .createIndex('billing_events_account_id_created_at_idx')
    .ifNotExists()
    .on('billing_events')
    .columns(['accountId', 'createdAt'])
    .execute()

  if (!(await hasSignupPlan(db))) {
    await db.schema
      .alterTable('domains')
      .addColumn('signupPlan', 'varchar(32)')
      .execute()
  }
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  if (await hasSignupPlan(db)) {
    await db.schema.alterTable('domains').dropColumn('signupPlan').execute()
  }
  // Dropping a table drops its indexes on both backends.
  await db.schema.dropTable('billing_events').ifExists().execute()
  await db.schema.dropTable('billing_subscriptions').ifExists().execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
const hasSignupPlan = async (db: Kysely<any>): Promise<boolean> => {
  const tables = await db.introspection.getTables()
  return Boolean(
    tables
      .find((table) => table.name === 'domains')
      ?.columns.some((column) => column.name === 'signupPlan')
  )
}
