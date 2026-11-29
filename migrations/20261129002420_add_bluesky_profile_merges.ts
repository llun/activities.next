import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds `bluesky_profile_merges`: one row joins a fediverse profile
// (`apActorId`) to the Bluesky actor row of the DID it hosts
// (`blueskyActorId`, `https://bsky.app/profile/<did>`), while the two act as
// one profile. `generation` is a random UUID minted per association, so a
// re-merge of the same pair gets a new one. No foreign keys, like the other
// `bluesky_*` tables: the actor purge cleans up.
//
// Readers resolve through it in both directions and fall back to the id they
// were given when no row exists (lib/database/domains/blueskyAccount/owner.ts),
// so the table is empty after this migration and nothing else changes.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable('bluesky_profile_merges')
    .ifNotExists()
    .addColumn('apActorId', 'varchar(255)', (col) => col.primaryKey())
    .addColumn('blueskyActorId', 'varchar(255)', (col) =>
      col.notNull().unique()
    )
    .addColumn('generation', 'varchar(36)', (col) => col.notNull())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  // A merge row says who owns a hosted Bluesky identity; dropping it would
  // split every merged profile. Refuse rather than delete data here.
  const row = await db
    .selectFrom('bluesky_profile_merges')
    .select('apActorId')
    .limit(1)
    .executeTakeFirst()
  if (row) {
    throw new Error(
      'bluesky_profile_merges has rows; roll back the ownership migration first'
    )
  }
  await db.schema.dropTable('bluesky_profile_merges').ifExists().execute()
}
