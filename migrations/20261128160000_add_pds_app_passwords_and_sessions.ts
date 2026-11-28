import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds the credentials Bluesky apps will sign in to a hosted account with:
// - `pds_app_passwords`: generated app passwords per DID. `prefix` is the
//   first 4 characters (20 of its 80 bits, not secret on their own), so
//   sign-in compares bcrypt (`passwordHash`) only against that account's rows
//   with the same prefix; the password itself is never stored.
//   `privileged` allows direct messages. Names are unique per DID.
// - `pds_sessions`: one row per signed-in app session. `currentRefreshJti` is
//   the only refresh token that rotates; `previousRefreshJti` is refused
//   without revoking until `previousRefreshGraceExpiresAt`, and any older one
//   revokes the session. `expiresAt` is the refresh token's expiry.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable('pds_app_passwords')
    .ifNotExists()
    .addColumn('id', 'varchar(36)', (col) => col.primaryKey())
    .addColumn('did', 'varchar(255)', (col) => col.notNull())
    .addColumn('name', 'varchar(64)', (col) => col.notNull())
    .addColumn('prefix', 'varchar(4)', (col) => col.notNull())
    .addColumn('passwordHash', 'varchar(255)', (col) => col.notNull())
    .addColumn('privileged', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('lastUsedAt', timestampType)
    .execute()
  await db.schema
    .createIndex('pds_app_passwords_did_name_unique')
    .ifNotExists()
    .on('pds_app_passwords')
    .columns(['did', 'name'])
    .unique()
    .execute()
  await db.schema
    .createIndex('pds_app_passwords_did_prefix_idx')
    .ifNotExists()
    .on('pds_app_passwords')
    .columns(['did', 'prefix'])
    .execute()

  await db.schema
    .createTable('pds_sessions')
    .ifNotExists()
    .addColumn('id', 'varchar(36)', (col) => col.primaryKey())
    .addColumn('did', 'varchar(255)', (col) => col.notNull())
    .addColumn('appPasswordId', 'varchar(36)', (col) => col.notNull())
    .addColumn('currentRefreshJti', 'varchar(64)', (col) =>
      col.notNull().unique()
    )
    .addColumn('previousRefreshJti', 'varchar(64)')
    .addColumn('previousRefreshGraceExpiresAt', timestampType)
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('refreshedAt', timestampType)
    .addColumn('expiresAt', timestampType, (col) => col.notNull())
    .execute()
  await db.schema
    .createIndex('pds_sessions_did_idx')
    .ifNotExists()
    .on('pds_sessions')
    .column('did')
    .execute()
  await db.schema
    .createIndex('pds_sessions_app_password_id_idx')
    .ifNotExists()
    .on('pds_sessions')
    .column('appPasswordId')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable('pds_sessions').ifExists().execute()
  await db.schema.dropTable('pds_app_passwords').ifExists().execute()
}
