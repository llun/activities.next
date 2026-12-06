import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds the server side of atproto OAuth sign-in for hosted accounts:
// - `pds_oauth_requests`: a pushed authorization request (PAR). `parameters`
//   is the validated authorization request, `clientAuth` how the client
//   authenticated (`none` or `private_key_jwt` with the key's `kid`), and
//   `dpopJkt` the DPoP key the request is bound to. Consent fills `did` and
//   `codeHash` (with `codeExpiresAt`); the code exchange deletes the row, so a
//   second exchange of the same code is a reuse.
// - `pds_oauth_sessions`: one row per authorized client session. Only the
//   SHA-256 of the current refresh token is stored (`refreshTokenHash`);
//   `expiresAt` is the session's maximum lifetime and `refreshExpiresAt` the
//   current refresh token's. Rows go with their hosted repo (on delete
//   cascade).
// - `pds_oauth_authorized_clients`: the scopes a DID has already approved for
//   a client, so a returning client asking for nothing more can skip consent.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'
  const jsonType = isSqlite ? 'json' : 'jsonb'

  await db.schema
    .createTable('pds_oauth_requests')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('domain', 'varchar(255)', (col) => col.notNull())
    .addColumn('clientId', 'text', (col) => col.notNull())
    .addColumn('clientAuth', jsonType, (col) => col.notNull())
    .addColumn('parameters', jsonType, (col) => col.notNull())
    .addColumn('dpopJkt', 'varchar(64)', (col) => col.notNull())
    .addColumn('did', 'varchar(255)')
    .addColumn('codeHash', 'varchar(64)', (col) => col.unique())
    .addColumn('codeExpiresAt', timestampType)
    .addColumn('expiresAt', timestampType, (col) => col.notNull())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()
  await db.schema
    .createIndex('pds_oauth_requests_expires_at_idx')
    .ifNotExists()
    .on('pds_oauth_requests')
    .column('expiresAt')
    .execute()

  await db.schema
    .createTable('pds_oauth_sessions')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('did', 'varchar(255)', (col) =>
      col.notNull().references('pds_repos.did').onDelete('cascade')
    )
    .addColumn('domain', 'varchar(255)', (col) => col.notNull())
    .addColumn('clientId', 'text', (col) => col.notNull())
    .addColumn('clientAuth', jsonType, (col) => col.notNull())
    .addColumn('scope', 'text', (col) => col.notNull())
    .addColumn('dpopJkt', 'varchar(64)', (col) => col.notNull())
    .addColumn('refreshTokenHash', 'varchar(64)', (col) =>
      col.notNull().unique()
    )
    .addColumn('refreshExpiresAt', timestampType, (col) => col.notNull())
    .addColumn('expiresAt', timestampType, (col) => col.notNull())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('lastUsedAt', timestampType)
    .execute()
  await db.schema
    .createIndex('pds_oauth_sessions_did_idx')
    .ifNotExists()
    .on('pds_oauth_sessions')
    .column('did')
    .execute()
  await db.schema
    .createIndex('pds_oauth_sessions_expires_at_idx')
    .ifNotExists()
    .on('pds_oauth_sessions')
    .column('expiresAt')
    .execute()

  await db.schema
    .createTable('pds_oauth_authorized_clients')
    .ifNotExists()
    .addColumn('did', 'varchar(255)', (col) =>
      col.notNull().references('pds_repos.did').onDelete('cascade')
    )
    .addColumn('clientId', 'text', (col) => col.notNull())
    .addColumn('scope', 'text', (col) => col.notNull())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addPrimaryKeyConstraint('pds_oauth_authorized_clients_pkey', [
      'did',
      'clientId'
    ])
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable('pds_oauth_authorized_clients').ifExists().execute()
  await db.schema.dropTable('pds_oauth_sessions').ifExists().execute()
  await db.schema.dropTable('pds_oauth_requests').ifExists().execute()
}
