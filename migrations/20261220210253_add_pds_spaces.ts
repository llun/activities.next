import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds the storage behind atproto permissioned spaces (stage 1: the account's
// own spaces with the personalspace policy). Space data never shares a table
// with public repo data, so a public reader cannot serve it by missing a
// filter:
// - `pds_spaces`: one row per (account, space): the account's repo in that
//   space (`setHash` LtHash state, `rev`), and the policy when the account is
//   its authority. `deletedAt` marks an owned, deleted space (tombstone).
// - `pds_space_records`: the records, keyed by the space's short id and the
//   `{collection}/{rkey}` path whose bytes order a STAR archive.
// - `pds_space_record_oplog`: each commit's operations, for `listRepoOps`.
// - `pds_space_record_blobs`: which blobs a space record names. Never mixed
//   into `pds_record_blobs`, whose rows make a blob publicly readable.
// - `pds_repos.kemKey`/`kemKeyDid`/`kemPublishedAt`: the account's encrypted
//   P-256 KEM key, created on first use and not published in stage 1.
// No foreign keys, like the other `pds_*` content tables: every delete is
// explicit and in one transaction.

const REPO_COLUMNS = ['kemKey', 'kemKeyDid', 'kemPublishedAt'] as const

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'
  const binaryType = isSqlite ? 'blob' : 'bytea'
  // Byte order on PostgreSQL, as `pds_records` declares its key columns.
  const byteOrdered = (length: number) =>
    isSqlite
      ? (`varchar(${length})` as const)
      : sql.raw(`varchar(${length}) collate "C"`)

  const tables = await db.introspection.getTables()
  const repos = tables.find((table) => table.name === 'pds_repos')
  const existing = new Set(repos?.columns.map((column) => column.name) ?? [])
  if (!existing.has('kemKey')) {
    await db.schema
      .alterTable('pds_repos')
      .addColumn('kemKey', 'text')
      .execute()
  }
  if (!existing.has('kemKeyDid')) {
    await db.schema
      .alterTable('pds_repos')
      .addColumn('kemKeyDid', 'varchar(255)')
      .execute()
  }
  if (!existing.has('kemPublishedAt')) {
    await db.schema
      .alterTable('pds_repos')
      .addColumn('kemPublishedAt', timestampType)
      .execute()
  }

  let spaces = db.schema.createTable('pds_spaces').ifNotExists()
  spaces = isSqlite
    ? spaces.addColumn('id', 'integer', (col) =>
        col.primaryKey().autoIncrement()
      )
    : spaces.addColumn('id', 'bigserial', (col) => col.primaryKey())
  await spaces
    .addColumn('did', 'varchar(255)', (col) => col.notNull())
    // `at:space/{authority}/{type}/{skey}`: DID <= 512, NSID <= 317 and
    // skey <= 512 characters, plus the prefix and separators.
    .addColumn('uri', byteOrdered(1400), (col) => col.notNull())
    .addColumn('authorityDid', 'varchar(512)', (col) => col.notNull())
    .addColumn('spaceType', byteOrdered(317), (col) => col.notNull())
    .addColumn('skey', byteOrdered(512), (col) => col.notNull())
    .addColumn('policy', 'text')
    .addColumn('setHash', binaryType)
    .addColumn('rev', 'varchar(32)')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('deletedAt', timestampType)
    .addUniqueConstraint('pds_spaces_did_uri_key', ['did', 'uri'])
    .execute()

  await db.schema
    .createIndex('pds_spaces_did_space_type_uri_idx')
    .ifNotExists()
    .on('pds_spaces')
    .columns(['did', 'spaceType', 'uri'])
    .execute()

  await db.schema
    .createTable('pds_space_records')
    .ifNotExists()
    .addColumn('spaceId', 'bigint', (col) => col.notNull())
    .addColumn('did', 'varchar(255)', (col) => col.notNull())
    // `{collection}/{rkey}`: STAR order is the bytes of this string, which is
    // not (collection, rkey) order ('.' sorts before '/').
    .addColumn('path', byteOrdered(830), (col) => col.notNull())
    .addColumn('collection', byteOrdered(317), (col) => col.notNull())
    .addColumn('rkey', byteOrdered(512), (col) => col.notNull())
    .addColumn('cid', 'varchar(255)', (col) => col.notNull())
    .addColumn('value', binaryType, (col) => col.notNull())
    .addColumn('repoRev', 'varchar(32)', (col) => col.notNull())
    .addColumn('indexedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addPrimaryKeyConstraint('pds_space_records_pkey', ['spaceId', 'path'])
    .execute()

  await db.schema
    .createIndex('pds_space_records_did_idx')
    .ifNotExists()
    .on('pds_space_records')
    .column('did')
    .execute()

  await db.schema
    .createTable('pds_space_record_oplog')
    .ifNotExists()
    .addColumn('spaceId', 'bigint', (col) => col.notNull())
    .addColumn('rev', 'varchar(32)', (col) => col.notNull())
    .addColumn('idx', 'integer', (col) => col.notNull())
    .addColumn('collection', byteOrdered(317), (col) => col.notNull())
    .addColumn('rkey', byteOrdered(512), (col) => col.notNull())
    .addColumn('cid', 'varchar(255)')
    .addColumn('prev', 'varchar(255)')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addPrimaryKeyConstraint('pds_space_record_oplog_pkey', [
      'spaceId',
      'rev',
      'idx'
    ])
    .execute()

  await db.schema
    .createIndex('pds_space_record_oplog_created_at_idx')
    .ifNotExists()
    .on('pds_space_record_oplog')
    .column('createdAt')
    .execute()

  await db.schema
    .createTable('pds_space_record_blobs')
    .ifNotExists()
    .addColumn('did', 'varchar(255)', (col) => col.notNull())
    .addColumn('spaceId', 'bigint', (col) => col.notNull())
    .addColumn('path', byteOrdered(830), (col) => col.notNull())
    .addColumn('blobCid', 'varchar(255)', (col) => col.notNull())
    .addPrimaryKeyConstraint('pds_space_record_blobs_pkey', [
      'spaceId',
      'path',
      'blobCid'
    ])
    .execute()

  await db.schema
    .createIndex('pds_space_record_blobs_did_blob_cid_idx')
    .ifNotExists()
    .on('pds_space_record_blobs')
    .columns(['did', 'blobCid'])
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema
    .dropIndex('pds_space_record_blobs_did_blob_cid_idx')
    .ifExists()
    .execute()
  await db.schema.dropTable('pds_space_record_blobs').ifExists().execute()
  await db.schema
    .dropIndex('pds_space_record_oplog_created_at_idx')
    .ifExists()
    .execute()
  await db.schema.dropTable('pds_space_record_oplog').ifExists().execute()
  await db.schema.dropIndex('pds_space_records_did_idx').ifExists().execute()
  await db.schema.dropTable('pds_space_records').ifExists().execute()
  await db.schema
    .dropIndex('pds_spaces_did_space_type_uri_idx')
    .ifExists()
    .execute()
  await db.schema.dropTable('pds_spaces').ifExists().execute()

  const tables = await db.introspection.getTables()
  const repos = tables.find((table) => table.name === 'pds_repos')
  const existing = new Set(repos?.columns.map((column) => column.name) ?? [])
  for (const column of REPO_COLUMNS) {
    if (existing.has(column)) {
      await db.schema.alterTable('pds_repos').dropColumn(column).execute()
    }
  }
}
