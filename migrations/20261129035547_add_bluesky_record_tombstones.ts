import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds `bluesky_record_tombstones`: one row per Bluesky post URI whose local
// copy was removed with its fediverse post (deleted, or narrowed from public)
// or deleted by its owner here. `upsertBlueskyPost` refuses a tombstoned URI,
// so a stale AppView answer (a Home sync, a thread, an author feed) cannot
// store the copy again; posting the same record again (narrow, then widen)
// clears the row. No foreign keys, like the other `bluesky_*` tables. The
// table starts empty, so nothing changes until a copy is deleted.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable('bluesky_record_tombstones')
    .ifNotExists()
    // The width of bluesky_records.uri.
    .addColumn('uri', 'varchar(512)', (col) => col.primaryKey())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable('bluesky_record_tombstones').ifExists().execute()
}
