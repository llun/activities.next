import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds what the training load (fitness, fatigue and form) is worked out from.
//
// `fitness_file_loads`: one row per fitness file with the parts of its load
// that do not depend on the athlete's thresholds: normalized power and the
// seconds it covers, and the seconds spent at each heart rate. The load itself
// is computed when read, from the thresholds in effect on the activity's date,
// so changing an FTP never needs every file re-read. Dated and typed like
// `fitness_best_efforts`, and read by (actorId, activityDate).
//
// `fitness_threshold_history`: the athlete's FTP, max and resting heart rate
// from a moment on, one row per change, so a past activity is scored with the
// numbers that applied then.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable('fitness_file_loads')
    .ifNotExists()
    .addColumn('fitnessFileId', 'varchar(255)', (col) =>
      col.primaryKey().references('fitness_files.id').onDelete('cascade')
    )
    .addColumn('actorId', 'varchar(255)', (col) =>
      col.notNull().references('actors.id').onDelete('cascade')
    )
    .addColumn('statusId', 'varchar(255)', (col) => col.notNull())
    .addColumn('activityType', 'varchar(255)')
    .addColumn('activityDate', timestampType, (col) => col.notNull())
    .addColumn('powerSeconds', sql`float`)
    .addColumn('normalizedPower', sql`float`)
    .addColumn('heartRateSeconds', sql`float`)
    .addColumn('heartRateHistogram', 'text')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()

  await db.schema
    .createIndex('fitness_file_loads_actor_date_idx')
    .ifNotExists()
    .on('fitness_file_loads')
    .columns(['actorId', 'activityDate'])
    .execute()

  await db.schema
    .createTable('fitness_threshold_history')
    .ifNotExists()
    .addColumn('id', 'varchar(255)', (col) => col.primaryKey())
    .addColumn('actorId', 'varchar(255)', (col) =>
      col.notNull().references('actors.id').onDelete('cascade')
    )
    .addColumn('effectiveFrom', timestampType, (col) => col.notNull())
    .addColumn('functionalThresholdPower', 'integer')
    .addColumn('maxHeartRate', 'integer')
    .addColumn('restingHeartRate', 'integer')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()

  await db.schema
    .createIndex('fitness_threshold_history_actor_effective_unique')
    .ifNotExists()
    .unique()
    .on('fitness_threshold_history')
    .columns(['actorId', 'effectiveFrom'])
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable('fitness_threshold_history').ifExists().execute()
  await db.schema.dropTable('fitness_file_loads').ifExists().execute()
}
