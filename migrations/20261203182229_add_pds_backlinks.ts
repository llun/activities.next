import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds `pds_backlinks`: per-repo subject-link index for the embedded ATProto
// PDS (shaped after atproto's actor-store `backlink` table, keyed per repo
// like the other `pds_*` tables). Maps `(did, collection, rkey, path)` to the
// subject DID (`path = 'subject'`) or AT-URI (`path = 'subject.uri'`) so
// duplicate likes, reposts, and follows are caught by one indexed lookup.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  // Byte order on PostgreSQL, as `pds_records` declares the columns it joins on.
  await db.schema
    .createTable('pds_backlinks')
    .ifNotExists()
    .addColumn('did', 'varchar(255)', (col) => col.notNull())
    .addColumn(
      'collection',
      isSqlite ? 'varchar(255)' : sql`varchar(255) collate "C"`,
      (col) => col.notNull()
    )
    .addColumn(
      'rkey',
      isSqlite ? 'varchar(512)' : sql`varchar(512) collate "C"`,
      (col) => col.notNull()
    )
    .addColumn('path', 'varchar(32)', (col) => col.notNull())
    .addColumn('linkTo', 'varchar(2048)', (col) => col.notNull())
    .addPrimaryKeyConstraint('pds_backlinks_pkey', [
      'did',
      'collection',
      'rkey',
      'path'
    ])
    .execute()

  await db.schema
    .createIndex('pds_backlinks_did_collection_path_link_to_idx')
    .ifNotExists()
    .on('pds_backlinks')
    .columns(['did', 'collection', 'path', 'linkTo'])
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema
    .dropIndex('pds_backlinks_did_collection_path_link_to_idx')
    .ifExists()
    .execute()
  await db.schema.dropTable('pds_backlinks').ifExists().execute()
}
