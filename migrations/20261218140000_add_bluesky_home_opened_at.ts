import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds `bluesky_accounts.homeOpenedAt`: when the account's owner last opened
// Home here (the web page or a client reading the home timeline). The Home
// sync sweep skips the Bluesky Home timeline of an account whose Home has not
// been opened for BLUESKY_HOME_IDLE_MS (lib/services/bluesky/homeOpened.ts),
// and opening Home again syncs it at once.
//
// Existing links start as opened now, so none of them pauses before its owner
// has had the full idle time to open Home. Null still syncs.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const tables = await db.introspection.getTables()
  const accounts = tables.find((table) => table.name === 'bluesky_accounts')
  if (accounts?.columns.some((column) => column.name === 'homeOpenedAt')) {
    return
  }
  await db.schema
    .alterTable('bluesky_accounts')
    .addColumn('homeOpenedAt', isSqlite ? 'datetime' : 'timestamptz')
    .execute()
  // SQLite gets epoch milliseconds, the form the app's driver writes:
  // CURRENT_TIMESTAMP would store text, which never compares less than the
  // number setBlueskyHomeOpenedAt binds, so those links could never be marked
  // opened again.
  await db
    .updateTable('bluesky_accounts')
    .set({ homeOpenedAt: isSqlite ? Date.now() : sql`CURRENT_TIMESTAMP` })
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema
    .alterTable('bluesky_accounts')
    .dropColumn('homeOpenedAt')
    .execute()
}
