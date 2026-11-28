import type { Kysely } from 'kysely'

// Adds the per-domain "Sign in from Bluesky apps" switch to `domains`:
// `blueskyClientSignIn` true or false overrides ACTIVITIES_BLUESKY_PDS's
// `clientSignIn` for the domain; NULL means the domain has no setting of its
// own and the environment decides (the behaviour before this column existed).

const COLUMN = 'blueskyClientSignIn'

// oxlint-disable-next-line typescript/no-explicit-any
const hasColumn = async (db: Kysely<any>) =>
  (
    (await db.introspection.getTables()).find(
      (table) => table.name === 'domains'
    )?.columns ?? []
  ).some((column) => column.name === COLUMN)

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  if (await hasColumn(db)) return
  await db.schema.alterTable('domains').addColumn(COLUMN, 'boolean').execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  if (!(await hasColumn(db))) return
  await db.schema.alterTable('domains').dropColumn(COLUMN).execute()
}
