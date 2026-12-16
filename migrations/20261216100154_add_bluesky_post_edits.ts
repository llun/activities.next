import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds `bluesky_post_edits`: the one edit Bluesky takes of a post, sent to its
// Bluesky copy by `EditBlueskyPostJob` (lib/services/bluesky/postEdit.ts).
// - `uri` is the Bluesky post's at-uri and the key: Bluesky takes one edit per
//   post, so inserting the row claims it, and a second edit finds it taken.
// - `statusId` is the local post the copy is of.
// - `baseCid` is the record being edited (putRecord's `swapRecord`), `newCid`
//   the record written, once it is, and `recordHash` a hash of the record
//   about to be written, so a retry whose answer was lost knows it is ours.
// - `snapshot` is what the claimed edit left of the post's images and content
//   warning (JSON), so the job sends nothing a later edit here changed.
// - `state` is `pending`, `sent` (written, waiting for the AppView to show
//   it), `shown`, `not_shown` (with `error`, the reason its author is told),
//   or `skipped`: an edit here Bluesky can't take (with `error`, why), after
//   which the copy no longer matches the post and takes no edit.
//
// Also adds `bluesky_sessions.canEditPosts`: whether the stored session may
// rewrite a post (putRecord), written with the session from its grant. False
// for every session stored before it until that session is written again
// (its next token refresh): the grant is only readable from the encrypted
// session.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable('bluesky_post_edits')
    .ifNotExists()
    .addColumn('uri', 'varchar(512)', (col) => col.primaryKey())
    .addColumn('statusId', 'varchar(255)', (col) => col.notNull())
    .addColumn('actorId', 'varchar(255)', (col) => col.notNull())
    .addColumn('did', 'varchar(255)', (col) => col.notNull())
    .addColumn('baseCid', 'varchar(255)', (col) => col.notNull())
    .addColumn('newCid', 'varchar(255)')
    .addColumn('recordHash', 'varchar(64)')
    .addColumn('snapshot', 'text')
    .addColumn('state', 'varchar(16)', (col) => col.notNull())
    .addColumn('error', 'text')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()
  await db.schema
    .createIndex('bluesky_post_edits_actor_idx')
    .ifNotExists()
    .on('bluesky_post_edits')
    .column('actorId')
    .execute()
  // Every status deletion clears the post's edit row by `statusId`.
  await db.schema
    .createIndex('bluesky_post_edits_status_idx')
    .ifNotExists()
    .on('bluesky_post_edits')
    .column('statusId')
    .execute()
  await db.schema
    .createIndex('bluesky_post_edits_state_updated_idx')
    .ifNotExists()
    .on('bluesky_post_edits')
    .columns(['state', 'updatedAt'])
    .execute()

  const tables = await db.introspection.getTables()
  const sessions = tables.find((table) => table.name === 'bluesky_sessions')
  if (!sessions?.columns.some((column) => column.name === 'canEditPosts')) {
    await db.schema
      .alterTable('bluesky_sessions')
      .addColumn('canEditPosts', 'boolean', (col) =>
        col.notNull().defaultTo(false)
      )
      .execute()
  }
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable('bluesky_post_edits').ifExists().execute()
  await db.schema
    .alterTable('bluesky_sessions')
    .dropColumn('canEditPosts')
    .execute()
}
