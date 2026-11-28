import type { Kysely } from 'kysely'

// Adds `domains.blueskyBareHandleActorId`: the one profile that may hold the
// served domain's bare handle (e.g. `@example.social`) as a Bluesky handle, on
// any served domain, while its account is an admin's. NULL keeps the rule
// before this column: an admin's profile on that same domain.

// oxlint-disable-next-line typescript/no-explicit-any
const hasColumn = async (db: Kysely<any>) =>
  (
    (await db.introspection.getTables()).find(
      (table) => table.name === 'domains'
    )?.columns ?? []
  ).some((column) => column.name === 'blueskyBareHandleActorId')

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  if (await hasColumn(db)) return
  await db.schema
    .alterTable('domains')
    .addColumn('blueskyBareHandleActorId', 'varchar(255)')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  if (!(await hasColumn(db))) return
  await db.schema
    .alterTable('domains')
    .dropColumn('blueskyBareHandleActorId')
    .execute()
}
