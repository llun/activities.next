import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Lets an actor have more than one route heatmap pyramid: one per variant (the
// full map, and later a sport, a year or both), with each pyramid's tiles kept
// apart.
//
// - `fitness_route_heatmap_pyramids` gains `variantKey` (`''` is the full map,
//   so every existing row is the full map through the column default) and
//   `lastOpenedAt` (when the owner last opened that variant). The unique key
//   moves from `(actorId)` to `(actorId, variantKey)`.
// - `fitness_route_heatmap_tiles` gains `pyramidId`, the row of the build that
//   wrote it, and its primary key moves from `(actorId, tileKey)` to
//   `(pyramidId, tileKey)`. Existing tiles are re-keyed in place to their
//   actor's pyramid row, so full maps stay sharp. A tile whose actor has no
//   pyramid row was unreachable (nothing serves it) and is deleted. `actorId`
//   stays, with its own index, for the actor foreign key's cascade.
//
// SQLite cannot change a primary key in place, so on SQLite the tiles table is
// rebuilt in this migration's transaction (docs/maintenance.md, "Migrations &
// schema dumps"): rename, create, copy with a row-count check, drop, index.
// PostgreSQL rewrites the table once under its lock.
//
// `down` deletes every variant pyramid and its tiles, then restores the old
// keys; the full maps survive it. Both directions are guarded, so a second run
// does nothing.

// oxlint-disable-next-line typescript/no-explicit-any
type AnyDb = Kysely<any>

const PYRAMIDS = 'fitness_route_heatmap_pyramids'
const TILES = 'fitness_route_heatmap_tiles'
const TILES_OLD = 'fitness_route_heatmap_tiles_old'

const isSqlite = (db: AnyDb) =>
  db.getExecutor().adapter instanceof SqliteAdapter

const hasVariantKey = async (db: AnyDb) =>
  (
    (await db.introspection.getTables()).find(
      (table) => table.name === PYRAMIDS
    )?.columns ?? []
  ).some((column) => column.name === 'variantKey')

// The tile columns before this migration, in their stored order.
const TILE_COLUMNS = [
  'actorId',
  'tileKey',
  'z',
  'x',
  'y',
  'version',
  'segments',
  'pointCount',
  'createdAt',
  'updatedAt'
] as const

const TILE_COLUMN_DEFINITIONS =
  "`actorId` varchar(255) not null, `tileKey` varchar(255) not null, `z` integer not null, `x` integer not null, `y` integer not null, `version` integer not null default '0', `segments` text, `pointCount` integer not null default '0', `createdAt` datetime not null, `updatedAt` datetime not null"

const SQLITE_TILES_WITH_PYRAMID = `CREATE TABLE \`${TILES}\` (${TILE_COLUMN_DEFINITIONS}, \`pyramidId\` varchar(255) not null, foreign key(\`actorId\`) references \`actors\`(\`id\`) on delete CASCADE, primary key (\`pyramidId\`, \`tileKey\`))`
const SQLITE_TILES_BEFORE = `CREATE TABLE \`${TILES}\` (${TILE_COLUMN_DEFINITIONS}, foreign key(\`actorId\`) references \`actors\`(\`id\`) on delete CASCADE, primary key (\`actorId\`, \`tileKey\`))`

const NEW_TILE_INDEXES = [
  `CREATE INDEX \`${TILES}_pyramid_version_idx\` on \`${TILES}\` (\`pyramidId\`, \`version\`)`,
  `CREATE INDEX \`${TILES}_pyramid_z_x_y_idx\` on \`${TILES}\` (\`pyramidId\`, \`z\`, \`x\`, \`y\`)`,
  `CREATE INDEX \`${TILES}_actor_idx\` on \`${TILES}\` (\`actorId\`)`
]
const OLD_TILE_INDEXES = [
  `CREATE INDEX \`${TILES}_actor_z_x_y_idx\` on \`${TILES}\` (\`actorId\`, \`z\`, \`x\`, \`y\`)`,
  `CREATE INDEX \`${TILES}_actor_version_idx\` on \`${TILES}\` (\`actorId\`, \`version\`)`
]

const quoted = (columns: readonly string[], prefix = '') =>
  columns.map((column) => `${prefix}"${column}"`).join(', ')

const count = async (db: AnyDb, query: string) => {
  const { rows } = await sql<{ total: number | string }>`${sql.raw(
    query
  )}`.execute(db)
  return Number(rows[0]?.total ?? 0)
}

// Dropping a table runs the foreign key actions of the tables that refer to
// it, and the rename moves its triggers to the old table (which the drop then
// deletes) and repoints views that name it. None of that exists for the tiles
// table today; refuse rather than lose it silently if it ever does.
const assertSqliteTilesRebuildIsSafe = async (db: AnyDb) => {
  const { rows: referrers } = await sql<{ name: string }>`
    select m.name as name
    from sqlite_master m, pragma_foreign_key_list(m.name) f
    where m.type = 'table' and f."table" = ${TILES}
  `.execute(db)
  const { rows: dependents } = await sql<{ name: string }>`
    select name from sqlite_master
    where type in ('trigger', 'view')
      and (tbl_name = ${TILES} or sql like ${`%${TILES}%`})
  `.execute(db)
  const blockers = [...referrers, ...dependents].map((row) => row.name)
  if (blockers.length > 0) {
    throw new Error(
      `Cannot rebuild ${TILES}: ${blockers.join(', ')} depend on it`
    )
  }
}

// Rebuilds the SQLite tiles table with `createTable`, copying `copyColumns`
// from the old table through `copySelect`. Fails, rolling the migration back,
// when the copy does not hold exactly `expected` rows.
const rebuildSqliteTiles = async (
  db: AnyDb,
  {
    createTable,
    insertColumns,
    copySelect,
    expectedQuery
  }: {
    createTable: string
    insertColumns: readonly string[]
    copySelect: string
    expectedQuery: string
  }
) => {
  await assertSqliteTilesRebuildIsSafe(db)
  await sql`${sql.raw(`ALTER TABLE \`${TILES}\` RENAME TO \`${TILES_OLD}\``)}`.execute(
    db
  )
  const expected = await count(db, expectedQuery)
  await sql`${sql.raw(createTable)}`.execute(db)
  await sql`${sql.raw(
    `INSERT INTO "${TILES}" (${quoted(insertColumns)}) ${copySelect}`
  )}`.execute(db)
  const copied = await count(db, `select count(*) as total from "${TILES}"`)
  if (copied !== expected) {
    throw new Error(
      `Rebuilding ${TILES} copied ${copied} rows, expected ${expected}`
    )
  }
  await sql`${sql.raw(`DROP TABLE "${TILES_OLD}"`)}`.execute(db)
}

const run = async (db: AnyDb, statements: string[]) => {
  for (const statement of statements) {
    await sql`${sql.raw(statement)}`.execute(db)
  }
}

export const up = async (db: AnyDb): Promise<void> => {
  if (await hasVariantKey(db)) return

  if (isSqlite(db)) {
    await run(db, [
      `ALTER TABLE \`${PYRAMIDS}\` ADD COLUMN \`variantKey\` varchar(255) not null default ''`,
      `ALTER TABLE \`${PYRAMIDS}\` ADD COLUMN \`lastOpenedAt\` datetime null`,
      `DROP INDEX \`${PYRAMIDS}_actor_unique\``,
      `CREATE UNIQUE INDEX \`${PYRAMIDS}_actor_variant_unique\` on \`${PYRAMIDS}\` (\`actorId\`, \`variantKey\`)`
    ])
    await rebuildSqliteTiles(db, {
      createTable: SQLITE_TILES_WITH_PYRAMID,
      insertColumns: [...TILE_COLUMNS, 'pyramidId'],
      copySelect: `select ${quoted(TILE_COLUMNS, 't.')}, p."id" from "${TILES_OLD}" t join "${PYRAMIDS}" p on p."actorId" = t."actorId" and p."variantKey" = ''`,
      expectedQuery: `select count(*) as total from "${TILES_OLD}" t where exists (select 1 from "${PYRAMIDS}" p where p."actorId" = t."actorId" and p."variantKey" = '')`
    })
    await run(db, NEW_TILE_INDEXES)
    return
  }

  await run(db, [
    `ALTER TABLE "${PYRAMIDS}" ADD COLUMN "variantKey" character varying(255) DEFAULT '' NOT NULL`,
    `ALTER TABLE "${PYRAMIDS}" ADD COLUMN "lastOpenedAt" timestamp with time zone`,
    `ALTER TABLE "${PYRAMIDS}" DROP CONSTRAINT "${PYRAMIDS}_actor_unique"`,
    `ALTER TABLE "${PYRAMIDS}" ADD CONSTRAINT "${PYRAMIDS}_actor_variant_unique" UNIQUE ("actorId", "variantKey")`,
    `ALTER TABLE "${TILES}" ADD COLUMN "pyramidId" character varying(255)`,
    // A correlated subquery rather than UPDATE ... FROM, which SQLite lacks
    // before 3.33 and the dumps keep portable.
    `UPDATE "${TILES}" SET "pyramidId" = (select p."id" from "${PYRAMIDS}" p where p."actorId" = "${TILES}"."actorId" and p."variantKey" = '')`,
    `DELETE FROM "${TILES}" WHERE "pyramidId" IS NULL`,
    `ALTER TABLE "${TILES}" ALTER COLUMN "pyramidId" SET NOT NULL`,
    `ALTER TABLE "${TILES}" DROP CONSTRAINT "${TILES}_pkey"`,
    `ALTER TABLE "${TILES}" ADD CONSTRAINT "${TILES}_pkey" PRIMARY KEY ("pyramidId", "tileKey")`,
    `DROP INDEX "${TILES}_actor_version_idx"`,
    `DROP INDEX "${TILES}_actor_z_x_y_idx"`,
    `CREATE INDEX "${TILES}_pyramid_version_idx" ON "${TILES}" ("pyramidId", version)`,
    `CREATE INDEX "${TILES}_pyramid_z_x_y_idx" ON "${TILES}" ("pyramidId", z, x, y)`,
    `CREATE INDEX "${TILES}_actor_idx" ON "${TILES}" ("actorId")`
  ])
}

export const down = async (db: AnyDb): Promise<void> => {
  if (!(await hasVariantKey(db))) return

  // Only the full map existed before: variant pyramids and their tiles go,
  // and so does any tile whose pyramid row is gone, so `(actorId, tileKey)` is
  // unique again before it becomes the key.
  await run(db, [
    `DELETE FROM "${TILES}" WHERE "pyramidId" NOT IN (select "id" from "${PYRAMIDS}" where "variantKey" = '')`,
    `DELETE FROM "${PYRAMIDS}" WHERE "variantKey" <> ''`
  ])

  if (isSqlite(db)) {
    await rebuildSqliteTiles(db, {
      createTable: SQLITE_TILES_BEFORE,
      insertColumns: TILE_COLUMNS,
      copySelect: `select ${quoted(TILE_COLUMNS)} from "${TILES_OLD}"`,
      expectedQuery: `select count(*) as total from "${TILES_OLD}"`
    })
    await run(db, [
      ...OLD_TILE_INDEXES,
      `DROP INDEX \`${PYRAMIDS}_actor_variant_unique\``,
      `ALTER TABLE \`${PYRAMIDS}\` DROP COLUMN \`lastOpenedAt\``,
      `ALTER TABLE \`${PYRAMIDS}\` DROP COLUMN \`variantKey\``,
      `CREATE UNIQUE INDEX \`${PYRAMIDS}_actor_unique\` on \`${PYRAMIDS}\` (\`actorId\`)`
    ])
    return
  }

  await run(db, [
    `ALTER TABLE "${TILES}" DROP CONSTRAINT "${TILES}_pkey"`,
    `ALTER TABLE "${TILES}" ADD CONSTRAINT "${TILES}_pkey" PRIMARY KEY ("actorId", "tileKey")`,
    `DROP INDEX "${TILES}_pyramid_version_idx"`,
    `DROP INDEX "${TILES}_pyramid_z_x_y_idx"`,
    `DROP INDEX "${TILES}_actor_idx"`,
    `CREATE INDEX "${TILES}_actor_version_idx" ON "${TILES}" ("actorId", version)`,
    `CREATE INDEX "${TILES}_actor_z_x_y_idx" ON "${TILES}" ("actorId", z, x, y)`,
    `ALTER TABLE "${TILES}" DROP COLUMN "pyramidId"`,
    `ALTER TABLE "${PYRAMIDS}" DROP CONSTRAINT "${PYRAMIDS}_actor_variant_unique"`,
    `ALTER TABLE "${PYRAMIDS}" DROP COLUMN "lastOpenedAt"`,
    `ALTER TABLE "${PYRAMIDS}" DROP COLUMN "variantKey"`,
    `ALTER TABLE "${PYRAMIDS}" ADD CONSTRAINT "${PYRAMIDS}_actor_unique" UNIQUE ("actorId")`
  ])
}
