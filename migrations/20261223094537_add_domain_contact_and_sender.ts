import type { Kysely } from 'kysely'

// Two optional settings on a served domain, both null (today's behaviour) until
// an admin sets them:
// - `domains.contactActorId`: the local profile the domain names as its contact.
// - `domains.emailFromAddress`: the address the domain's email is sent from.
const COLUMNS = ['contactActorId', 'emailFromAddress'] as const

// oxlint-disable-next-line typescript/no-explicit-any
const existingColumns = async (db: Kysely<any>): Promise<string[]> => {
  const tables = await db.introspection.getTables()
  return (
    tables
      .find((table) => table.name === 'domains')
      ?.columns.map((column) => column.name) ?? []
  )
}

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const existing = await existingColumns(db)
  for (const column of COLUMNS) {
    if (existing.includes(column)) continue
    await db.schema
      .alterTable('domains')
      .addColumn(column, 'varchar(255)')
      .execute()
  }
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  const existing = await existingColumns(db)
  for (const column of COLUMNS) {
    if (!existing.includes(column)) continue
    await db.schema.alterTable('domains').dropColumn(column).execute()
  }
}
