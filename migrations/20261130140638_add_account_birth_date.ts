import type { Kysely } from 'kysely'

// Adds `accounts.birthDate`: the account's private birth date, as a plain
// `YYYY-MM-DD` text (date only, so no timezone can shift it; the same column
// works on SQLite and PostgreSQL). It is read only by the account's own
// settings page and by the PDS's computed `declaredAgePref`; it is never part
// of the domain `Account` type, so it cannot reach a profile, an API entity or
// a federated object. Null on every account until its owner sets one.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const tables = await db.introspection.getTables()
  const accounts = tables.find((table) => table.name === 'accounts')
  if (accounts?.columns.some((column) => column.name === 'birthDate')) {
    return
  }
  await db.schema
    .alterTable('accounts')
    .addColumn('birthDate', 'text')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.alterTable('accounts').dropColumn('birthDate').execute()
}
