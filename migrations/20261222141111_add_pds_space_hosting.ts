import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds the storage a space's authority and a repo host need to share atproto
// permissioned spaces with other accounts:
// - `pds_space_members`: the member list of a memberspace, on its authority.
//   The primary key's byte order is the `listMembers` cursor order.
// - `pds_space_writers`: the accounts that wrote to a space, on its authority:
//   each repo's last known `rev` and 32-byte set-hash digest. `spaceRev`
//   orders the changes, and the space's own revision is the newest of them, so
//   a removed writer keeps its row with `removedAt` set.
// - `pds_space_notify_registrations`: the sync endpoints to tell about updates.
//   `registrationKey` is the base64url SHA-256 of `{endpoint}\n{token}`: the
//   two together are too long for a PostgreSQL btree entry. `pendingNotice`
//   (`spaceDeleted` or `registrationExpired`) is owed until `noticeUntil`.
// - `pds_space_revoked_credentials`: space credentials an authority revoked, on
//   the repo host. `credentialKey` is the base64url SHA-256 of
//   `{space}\n{jti}`; a row serves every account here and goes at `expiresAt`.
// `spaceId` is `pds_spaces.id` of the authority's own row. No foreign keys,
// like the other `pds_*` content tables: every delete is explicit.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'
  const binaryType = isSqlite ? 'blob' : 'bytea'
  // Byte order on PostgreSQL, as `pds_spaces` declares its key columns.
  const byteOrdered = (length: number) =>
    isSqlite
      ? (`varchar(${length})` as const)
      : sql.raw(`varchar(${length}) collate "C"`)

  await db.schema
    .createTable('pds_space_members')
    .ifNotExists()
    .addColumn('spaceId', 'bigint', (col) => col.notNull())
    .addColumn('memberDid', byteOrdered(512), (col) => col.notNull())
    .addColumn('canRead', 'boolean', (col) => col.notNull())
    .addColumn('canWrite', 'boolean', (col) => col.notNull())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addPrimaryKeyConstraint('pds_space_members_pkey', ['spaceId', 'memberDid'])
    .execute()

  await db.schema
    .createTable('pds_space_writers')
    .ifNotExists()
    .addColumn('spaceId', 'bigint', (col) => col.notNull())
    .addColumn('writerDid', byteOrdered(512), (col) => col.notNull())
    .addColumn('repoRev', 'varchar(32)', (col) => col.notNull())
    .addColumn('data', binaryType, (col) => col.notNull())
    .addColumn('spaceRev', byteOrdered(32), (col) => col.notNull())
    .addColumn('removedAt', timestampType)
    .addPrimaryKeyConstraint('pds_space_writers_pkey', ['spaceId', 'writerDid'])
    .execute()

  await db.schema
    .createIndex('pds_space_writers_space_id_space_rev_idx')
    .ifNotExists()
    .on('pds_space_writers')
    .columns(['spaceId', 'spaceRev'])
    .execute()

  let registrations = db.schema
    .createTable('pds_space_notify_registrations')
    .ifNotExists()
  registrations = isSqlite
    ? registrations.addColumn('id', 'integer', (col) =>
        col.primaryKey().autoIncrement()
      )
    : registrations.addColumn('id', 'bigserial', (col) => col.primaryKey())
  await registrations
    .addColumn('spaceId', 'bigint', (col) => col.notNull())
    .addColumn('registrationKey', 'char(43)', (col) => col.notNull())
    .addColumn('endpoint', 'varchar(2048)', (col) => col.notNull())
    .addColumn('token', 'varchar(512)', (col) => col.notNull())
    .addColumn('expiresAt', timestampType, (col) => col.notNull())
    .addColumn('expiryNotified', 'boolean', (col) =>
      col.notNull().defaultTo(false)
    )
    .addColumn('pendingNotice', 'varchar(32)')
    .addColumn('noticeAttempts', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('noticeUntil', timestampType)
    .addUniqueConstraint(
      'pds_space_notify_registrations_space_registration_key',
      ['spaceId', 'registrationKey']
    )
    .execute()

  await db.schema
    .createIndex('pds_space_notify_registrations_space_id_expires_at_idx')
    .ifNotExists()
    .on('pds_space_notify_registrations')
    .columns(['spaceId', 'expiresAt'])
    .execute()

  await db.schema
    .createTable('pds_space_revoked_credentials')
    .ifNotExists()
    .addColumn('credentialKey', 'char(43)', (col) => col.notNull())
    .addColumn('expiresAt', timestampType, (col) => col.notNull())
    .addPrimaryKeyConstraint('pds_space_revoked_credentials_pkey', [
      'credentialKey'
    ])
    .execute()

  await db.schema
    .createIndex('pds_space_revoked_credentials_expires_at_idx')
    .ifNotExists()
    .on('pds_space_revoked_credentials')
    .column('expiresAt')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  // Dropping a table drops its indexes on both backends.
  await db.schema
    .dropTable('pds_space_revoked_credentials')
    .ifExists()
    .execute()
  await db.schema
    .dropTable('pds_space_notify_registrations')
    .ifExists()
    .execute()
  await db.schema.dropTable('pds_space_writers').ifExists().execute()
  await db.schema.dropTable('pds_space_members').ifExists().execute()
}
