import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds the storage behind the checks of what accounts on a paid plan post
// (off unless an admin sets paid plans up):
// - `media_checks`: what the check of a stored file found, by its path. A file
//   without a row was not checked yet.
// - `held_posts`: posts kept back from everyone but their author, waiting for
//   the checks or for a moderator. They are not in `statuses`, so no feed,
//   search or federation path can show one. `params` is the post as it will be
//   made (lib/services/statuses/publishPostDraft.ts).

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const timestampType =
    db.getExecutor().adapter instanceof SqliteAdapter
      ? 'datetime'
      : 'timestamptz'

  await db.schema
    .createTable('media_checks')
    .ifNotExists()
    .addColumn('path', 'varchar(255)', (col) => col.primaryKey())
    // Null for a file known by its URL alone (an avatar).
    .addColumn('mediaId', 'integer', (col) =>
      col.references('medias.id').onDelete('cascade')
    )
    .addColumn('verdict', 'varchar(16)', (col) => col.notNull())
    .addColumn('reasons', 'text', (col) => col.notNull())
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()

  // For the cascade.
  await db.schema
    .createIndex('media_checks_media_id')
    .ifNotExists()
    .on('media_checks')
    .column('mediaId')
    .execute()

  await db.schema
    .createTable('held_posts')
    .ifNotExists()
    .addColumn('id', 'varchar(255)', (col) => col.primaryKey())
    .addColumn('actorId', 'varchar(255)', (col) =>
      col.notNull().references('actors.id').onDelete('cascade')
    )
    .addColumn('params', 'text', (col) => col.notNull())
    .addColumn('state', 'varchar(16)', (col) => col.notNull())
    .addColumn('reasons', 'text', (col) => col.notNull())
    .addColumn('idempotencyKey', 'varchar(255)')
    .addColumn('statusId', 'varchar(255)')
    .addColumn('appealText', 'text')
    .addColumn('appealedAt', timestampType)
    .addColumn('decidedAt', timestampType)
    .addColumn('decidedByActorId', 'varchar(255)')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addUniqueConstraint('held_posts_actor_idempotency_key_unique', [
      'actorId',
      'idempotencyKey'
    ])
    .execute()

  await db.schema
    .createIndex('held_posts_actor_created_id')
    .ifNotExists()
    .on('held_posts')
    .columns(['actorId', 'createdAt', 'id'])
    .execute()

  await db.schema
    .createIndex('held_posts_state_created_id')
    .ifNotExists()
    .on('held_posts')
    .columns(['state', 'createdAt', 'id'])
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  // Dropping a table drops its indexes on both backends.
  await db.schema.dropTable('held_posts').ifExists().execute()
  await db.schema.dropTable('media_checks').ifExists().execute()
}
