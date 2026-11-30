import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Adds `fitness_planned_routes`: one row per route an actor planned in
// Fitness > Routes. `route` is the editable document as JSON text (waypoints
// plus one line per stretch between them), the totals beside it are computed
// from that document on every save, and `previewPolyline` is a small outline
// the list draws without reading the document. `shareToken` is the capability
// behind a share link: null until the owner shares the route, unique so a link
// names one route. The first index serves the owner's list, newest first.

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  const isSqlite = db.getExecutor().adapter instanceof SqliteAdapter
  const timestampType = isSqlite ? 'datetime' : 'timestamptz'

  await db.schema
    .createTable('fitness_planned_routes')
    .ifNotExists()
    .addColumn('id', 'varchar(255)', (col) => col.primaryKey())
    .addColumn('actorId', 'varchar(255)', (col) =>
      col.notNull().references('actors.id').onDelete('cascade')
    )
    .addColumn('name', 'varchar(255)', (col) => col.notNull())
    .addColumn('description', 'text')
    .addColumn('sport', 'varchar(64)', (col) => col.notNull())
    .addColumn('distanceMeters', sql`float`, (col) => col.notNull())
    .addColumn('elevationGainMeters', sql`float`)
    .addColumn('elevationLossMeters', sql`float`)
    .addColumn('previewPolyline', 'text', (col) => col.notNull())
    .addColumn('route', 'text', (col) => col.notNull())
    .addColumn('shareToken', 'varchar(255)')
    .addColumn('createdAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .addColumn('updatedAt', timestampType, (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`)
    )
    .execute()

  await db.schema
    .createIndex('fitness_planned_routes_actor_updated_idx')
    .ifNotExists()
    .on('fitness_planned_routes')
    .columns(['actorId', 'updatedAt'])
    .execute()

  await db.schema
    .createIndex('fitness_planned_routes_sharetoken_unique')
    .ifNotExists()
    .unique()
    .on('fitness_planned_routes')
    .column('shareToken')
    .execute()
}

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  await db.schema.dropTable('fitness_planned_routes').ifExists().execute()
}
