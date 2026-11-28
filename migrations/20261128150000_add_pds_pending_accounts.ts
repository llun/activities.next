import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds `pds_pending_accounts`: a hosted Bluesky account that has been signed
// but not yet created here. The row is written before the genesis operation
// is sent to the PLC directory and removed once the local repo exists, so:
// - a create that times out at the directory, or fails locally after the
//   directory accepted it, is resumed with the same DID, signing key and
//   operation instead of registering a second DID;
// - its handle is reserved meanwhile (unique), so two creates racing for one
//   handle cannot both reach the directory.
// `signingKey` is encrypted the way `pds_repos.signingKey` is (bound to the
// DID). One pending account per actor.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable('pds_pending_accounts')
    .ifNotExists()
    .addColumn('actorId', 'varchar(255)', (col) => col.primaryKey())
    .addColumn('did', 'varchar(255)', (col) => col.notNull().unique())
    .addColumn('domain', 'varchar(255)', (col) => col.notNull())
    .addColumn('handle', 'varchar(253)', (col) => col.notNull().unique())
    .addColumn('signingKey', 'text', (col) => col.notNull())
    .addColumn('plcOperation', 'text', (col) => col.notNull())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable('pds_pending_accounts').ifExists().execute()
}
