import type { Kysely } from 'kysely'

// Adds `fitness_threshold_history.source`: 'manual' for a past value the
// athlete added or edited by hand in Fitness → Zones → History, NULL for an
// entry the zones form wrote when it saved. The History list labels the hand
// entries; the training load reads every entry the same way.

// oxlint-disable-next-line typescript/no-explicit-any
const hasColumn = async (db: Kysely<any>) =>
  (
    (await db.introspection.getTables()).find(
      (table) => table.name === 'fitness_threshold_history'
    )?.columns ?? []
  ).some((column) => column.name === 'source')

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  if (await hasColumn(db)) return
  await db.schema
    .alterTable('fitness_threshold_history')
    .addColumn('source', 'varchar(16)')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  if (!(await hasColumn(db))) return
  await db.schema
    .alterTable('fitness_threshold_history')
    .dropColumn('source')
    .execute()
}
