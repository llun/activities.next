import type { Kysely } from 'kysely'

// `billing_subscriptions.extraStorage`: steps of extra storage the account has
// now; `nextExtraStorage`: what it pays for from its next period on. How big a
// step is stands in lib/services/billing/plans.ts.
const COLUMNS = ['extraStorage', 'nextExtraStorage']

// oxlint-disable-next-line typescript/no-explicit-any
const getExisting = async (db: Kysely<any>): Promise<string[]> => {
  const tables = await db.introspection.getTables()
  const names = tables
    .find((table) => table.name === 'billing_subscriptions')
    ?.columns.map((column) => column.name)
  return COLUMNS.filter((name) => names?.includes(name))
}

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const existing = await getExisting(db)
  for (const name of COLUMNS.filter((column) => !existing.includes(column))) {
    await db.schema
      .alterTable('billing_subscriptions')
      .addColumn(name, 'integer', (col) => col.notNull().defaultTo(0))
      .execute()
  }
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  for (const name of await getExisting(db)) {
    await db.schema
      .alterTable('billing_subscriptions')
      .dropColumn(name)
      .execute()
  }
}
