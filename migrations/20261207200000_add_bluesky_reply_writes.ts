import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds `bluesky_reply_writes`: a reply to a Bluesky post that is stored here
// at once and written to the author's PDS by `PostBlueskyReplyJob`.
// - `statusId` is the reply's stored status (`blueskyPostId(did, rkey)`), and
//   `uri` the record it is written under: the rkey is picked here, so a retry
//   writes or adopts the same record and never posts twice.
// - `record` is the exact `app.bsky.feed.post` record (JSON) to write, and
//   `text` the reply as typed, kept so a failure notification can show it
//   after the stored status is gone.
// - `state` is `pending`, `posting` (claimed by `attemptId`), `posted` (with
//   the record's `cid`) or `failed` (with `error`).

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable('bluesky_reply_writes')
    .ifNotExists()
    .addColumn('statusId', 'varchar(255)', (col) => col.primaryKey())
    .addColumn('actorId', 'varchar(255)', (col) => col.notNull())
    .addColumn('did', 'varchar(255)', (col) => col.notNull())
    .addColumn('uri', 'varchar(512)', (col) => col.notNull().unique())
    .addColumn('parentStatusId', 'varchar(255)', (col) => col.notNull())
    .addColumn('record', 'text', (col) => col.notNull())
    .addColumn('text', 'text', (col) => col.notNull())
    .addColumn('state', 'varchar(16)', (col) => col.notNull())
    .addColumn('attemptId', 'varchar(64)')
    .addColumn('cid', 'varchar(255)')
    .addColumn('error', 'text')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()
  await db.schema
    .createIndex('bluesky_reply_writes_actor_idx')
    .ifNotExists()
    .on('bluesky_reply_writes')
    .column('actorId')
    .execute()
  await db.schema
    .createIndex('bluesky_reply_writes_state_updated_idx')
    .ifNotExists()
    .on('bluesky_reply_writes')
    .columns(['state', 'updatedAt'])
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable('bluesky_reply_writes').ifExists().execute()
}
