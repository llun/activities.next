import type { Kysely } from 'kysely'

// Adds `statuses.blueskyLabels`: a JSON array of the Bluesky labels stored
// with a Bluesky post (lib/utils/blueskyLabels.ts), applied per viewer when it
// renders. NULL for non-Bluesky posts and for Bluesky posts stored before this
// column; an empty array means a stored post that carries no labels.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const tables = await db.introspection.getTables()
  const statuses = tables.find((table) => table.name === 'statuses')
  if (statuses?.columns.some((column) => column.name === 'blueskyLabels')) {
    return
  }
  await db.schema
    .alterTable('statuses')
    .addColumn('blueskyLabels', 'text')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.alterTable('statuses').dropColumn('blueskyLabels').execute()
}
