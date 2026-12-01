import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Keeps every replaced refresh token of a hosted PDS app session, as Bluesky's
// reference PDS does, instead of the single `previousRefreshJti` slot on
// `pds_sessions`:
// - `pds_session_refresh_tokens`: one row per replaced refresh token. `jti`
//   is the replaced token, `nextJti` the token that replaced it, which a reuse
//   of `jti` gets again until `graceExpiresAt`; after that the reuse is
//   refused and the session goes on. Rows go with their session (on delete
//   cascade) and expired ones are tidied on each rotation.
// - `pds_sessions.previousRefreshJti` / `previousRefreshGraceExpiresAt` are
//   copied into the new table and kept: this release still writes them (and
//   no longer reads them), so the previous release keeps refreshing while a
//   deploy rolls out, and `down` needs only drop the new table.
//
// `up` is safe to run twice: the copy skips jtis already present.

const TABLE = 'pds_session_refresh_tokens'
const OLD_COLUMNS = ['previousRefreshJti', 'previousRefreshGraceExpiresAt']

// oxlint-disable-next-line typescript/no-explicit-any
const sessionColumns = async (db: Kysely<any>) =>
  new Set(
    (await db.introspection.getTables())
      .find((table) => table.name === 'pds_sessions')
      ?.columns.map((column) => column.name) ?? []
  )

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable(TABLE)
    .ifNotExists()
    .addColumn('jti', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('sessionId', 'varchar(36)', (col) =>
      col.notNull().references('pds_sessions.id').onDelete('cascade')
    )
    .addColumn('nextJti', 'varchar(64)', (col) => col.notNull())
    .addColumn('graceExpiresAt', timestampType, (col) => col.notNull())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()
  await db.schema
    .createIndex('pds_session_refresh_tokens_session_id_idx')
    .ifNotExists()
    .on(TABLE)
    .column('sessionId')
    .execute()

  const columns = await sessionColumns(db)
  if (!OLD_COLUMNS.every((column) => columns.has(column))) return

  await db
    .insertInto(TABLE)
    .columns(['jti', 'sessionId', 'nextJti', 'graceExpiresAt', 'createdAt'])
    .expression((eb) =>
      eb
        .selectFrom('pds_sessions')
        .select([
          'pds_sessions.previousRefreshJti',
          'pds_sessions.id',
          'pds_sessions.currentRefreshJti',
          'pds_sessions.previousRefreshGraceExpiresAt',
          sql`CURRENT_TIMESTAMP`.as('createdAt')
        ])
        .where('pds_sessions.previousRefreshJti', 'is not', null)
        .where('pds_sessions.previousRefreshGraceExpiresAt', 'is not', null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom(`${TABLE} as existing`)
                .select('existing.jti')
                .whereRef(
                  'existing.jti',
                  '=',
                  'pds_sessions.previousRefreshJti'
                )
            )
          )
        )
    )
    .execute()
}

// The old slot was still written alongside the new table, so it is current.
// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable(TABLE).ifExists().execute()
}
