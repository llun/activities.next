import type { Kysely } from 'kysely'

// Adds `gallery_gears.clockOffsetSeconds`: how far a camera's clock was off
// the last time its owner placed its photos on a ride (seconds to add to a
// photo's `takenAt`). The next placing starts from it. Null until set.

// oxlint-disable-next-line typescript/no-explicit-any
const hasColumn = async (db: Kysely<any>) =>
  (
    (await db.introspection.getTables()).find(
      (table) => table.name === 'gallery_gears'
    )?.columns ?? []
  ).some((column) => column.name === 'clockOffsetSeconds')

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  if (await hasColumn(db)) return
  await db.schema
    .alterTable('gallery_gears')
    .addColumn('clockOffsetSeconds', 'integer')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  if (!(await hasColumn(db))) return
  await db.schema
    .alterTable('gallery_gears')
    .dropColumn('clockOffsetSeconds')
    .execute()
}
