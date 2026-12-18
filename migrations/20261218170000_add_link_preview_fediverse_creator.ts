import type { Kysely } from 'kysely'

// Adds `link_previews.fediverseCreator`: the `user@domain` handle a linked
// page names in `<meta name="fediverse:creator">`, normalized by
// parseOpenGraphMetadata (null when the page names none or the value is not a
// handle). It backs the PreviewCard `authors` credit and the web card's
// "More from" row. A plain column because the table has no JSON column to
// carry it, and the card is cached per URL, so it belongs on this row rather
// than on the status.

// oxlint-disable-next-line typescript/no-explicit-any
const hasColumn = async (db: Kysely<any>) =>
  (
    (await db.introspection.getTables()).find(
      (table) => table.name === 'link_previews'
    )?.columns ?? []
  ).some((column) => column.name === 'fediverseCreator')

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  if (await hasColumn(db)) return
  await db.schema
    .alterTable('link_previews')
    .addColumn('fediverseCreator', 'varchar(255)')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  if (!(await hasColumn(db))) return
  await db.schema
    .alterTable('link_previews')
    .dropColumn('fediverseCreator')
    .execute()
}
