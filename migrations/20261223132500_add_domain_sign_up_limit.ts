import type { Kysely } from 'kysely'

// - `domains.signupDailyLimit`: how many accounts may sign up on a domain that
//   sells a plan in 24 hours; null (every row until an admin sets it) uses the
//   default in lib/services/domains/signUpLimit.ts.
// - an index for counting them: `accounts` by sign-up domain and time.
const INDEX = 'accounts_signupdomain_createdat_index'

// oxlint-disable-next-line typescript/no-explicit-any
const hasColumn = async (db: Kysely<any>): Promise<boolean> => {
  const tables = await db.introspection.getTables()
  return Boolean(
    tables
      .find((table) => table.name === 'domains')
      ?.columns.some((column) => column.name === 'signupDailyLimit')
  )
}

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  if (!(await hasColumn(db))) {
    await db.schema
      .alterTable('domains')
      .addColumn('signupDailyLimit', 'integer')
      .execute()
  }
  await db.schema
    .createIndex(INDEX)
    .ifNotExists()
    .on('accounts')
    .columns(['signUpDomain', 'createdAt'])
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropIndex(INDEX).ifExists().execute()
  if (await hasColumn(db)) {
    await db.schema
      .alterTable('domains')
      .dropColumn('signupDailyLimit')
      .execute()
  }
}
