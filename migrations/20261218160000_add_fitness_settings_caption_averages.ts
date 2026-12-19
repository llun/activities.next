import type { Kysely } from 'kysely'

// Adds `fitness_settings.captionAverages`: when true, the caption of a new
// ride post adds the average speed, power and heart rate after the distance,
// time and climbing. Off by default; posts already published keep their text.

// oxlint-disable-next-line typescript/no-explicit-any
const hasColumn = async (db: Kysely<any>) =>
  (
    (await db.introspection.getTables()).find(
      (table) => table.name === 'fitness_settings'
    )?.columns ?? []
  ).some((column) => column.name === 'captionAverages')

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  if (await hasColumn(db)) return
  await db.schema
    .alterTable('fitness_settings')
    .addColumn('captionAverages', 'boolean', (column) =>
      column.notNull().defaultTo(false)
    )
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  if (!(await hasColumn(db))) return
  await db.schema
    .alterTable('fitness_settings')
    .dropColumn('captionAverages')
    .execute()
}
