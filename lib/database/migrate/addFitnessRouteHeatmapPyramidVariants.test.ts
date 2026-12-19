import { sql } from 'kysely'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { createActor } from '@/lib/database/testing/fitnessRouteHeatmapTileTestHelpers'
import {
  down,
  up
} from '@/migrations/20261219213029_add_fitness_route_heatmap_pyramid_variants'

const testDb = createTestDatabase()

const PYRAMIDS = 'fitness_route_heatmap_pyramids'
const TILES = 'fitness_route_heatmap_tiles'

const raw = async <T>(query: string) =>
  (await sql<T>`${sql.raw(query)}`.execute(testDb.db)).rows

const columnsOf = async (table: string) =>
  (
    (await testDb.db.introspection.getTables()).find(
      (candidate) => candidate.name === table
    )?.columns ?? []
  ).map((column) => column.name)

const indexesOf = async (table: string) => {
  if (testDb.backend === 'pg') {
    const rows = await raw<{ name: string }>(
      `select indexname as name from pg_indexes where schemaname = current_schema() and tablename = '${table}'`
    )
    return rows.map((row) => row.name).sort()
  }
  const rows = await raw<{ name: string }>(
    `select name from sqlite_master where type = 'index' and tbl_name = '${table}' and name not like 'sqlite_autoindex_%'`
  )
  return rows.map((row) => row.name).sort()
}

const primaryKeyOf = async (table: string) => {
  if (testDb.backend === 'pg') {
    const rows = await raw<{ column: string }>(
      `select a.attname as "column"
       from pg_index i
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
       where i.indrelid = '${table}'::regclass and i.indisprimary
       order by array_position(i.indkey, a.attnum)`
    )
    return rows.map((row) => row.column)
  }
  const rows = await raw<{ name: string; pk: number }>(
    `select name, pk from pragma_table_info('${table}') where pk > 0 order by pk`
  )
  return rows.map((row) => row.name)
}

const NOW = new Date('2026-12-19T12:00:00.000Z')

const insertPyramid = async (id: string, actorId: string) => {
  await sql`
    insert into ${sql.table(PYRAMIDS)}
      (id, "actorId", status, version, "claimSeq", "createdAt", "updatedAt")
    values (${id}, ${actorId}, 'completed', 3, 2, ${NOW}, ${NOW})
  `.execute(testDb.db)
}

const insertOldTile = async (actorId: string, tileKey: string) => {
  await sql`
    insert into ${sql.table(TILES)}
      ("actorId", "tileKey", z, x, y, version, segments, "pointCount", "createdAt", "updatedAt")
    values (${actorId}, ${tileKey}, 5, 1, 2, 3, ${'[]'}, 7, ${NOW}, ${NOW})
  `.execute(testDb.db)
}

const byTile = (
  a: { actorId: string; tileKey: string },
  b: { actorId: string; tileKey: string }
) => `${a.actorId}|${a.tileKey}`.localeCompare(`${b.actorId}|${b.tileKey}`)

const tilesInTable = async () =>
  (
    await raw<{
      actorId: string
      tileKey: string
      pyramidId?: string
      pointCount: number | string
    }>(`select * from "${TILES}"`)
  )
    .map((row) => ({
      actorId: row.actorId,
      tileKey: row.tileKey,
      pyramidId: row.pyramidId,
      pointCount: Number(row.pointCount)
    }))
    .sort(byTile)

describe('20261219213029_add_fitness_route_heatmap_pyramid_variants', () => {
  beforeAll(async () => {
    await testDb.prepare()
    await testDb.database.migrate()
  })

  afterAll(async () => {
    await testDb.destroy()
  })

  it('re-keys existing tiles to their full-map row, round-trips through down, and runs each direction once', async () => {
    await down(testDb.db)
    expect(await columnsOf(PYRAMIDS)).not.toContain('variantKey')
    expect(await columnsOf(PYRAMIDS)).not.toContain('lastOpenedAt')
    expect(await columnsOf(TILES)).not.toContain('pyramidId')
    expect(await primaryKeyOf(TILES)).toEqual(['actorId', 'tileKey'])
    // A second down finds nothing to undo.
    await down(testDb.db)

    const built = await createActor(testDb.database)
    const other = await createActor(testDb.database)
    const orphan = await createActor(testDb.database)
    await insertPyramid('pyramid-built', built)
    await insertPyramid('pyramid-other', other)
    await insertOldTile(built, '5:1:2')
    await insertOldTile(built, '5:1:3')
    await insertOldTile(other, '5:1:2')
    // No pyramid row: nothing ever served this tile.
    await insertOldTile(orphan, '5:1:2')

    await up(testDb.db)
    // A second up finds the column and does nothing.
    await up(testDb.db)

    expect(await columnsOf(PYRAMIDS)).toEqual(
      expect.arrayContaining(['variantKey', 'lastOpenedAt'])
    )
    expect(await primaryKeyOf(TILES)).toEqual(['pyramidId', 'tileKey'])
    expect(await indexesOf(TILES)).toEqual(
      expect.arrayContaining([
        `${TILES}_pyramid_version_idx`,
        `${TILES}_pyramid_z_x_y_idx`,
        `${TILES}_actor_idx`
      ])
    )
    expect(await indexesOf(TILES)).not.toEqual(
      expect.arrayContaining([`${TILES}_actor_version_idx`])
    )
    expect(await indexesOf(TILES)).not.toEqual(
      expect.arrayContaining([`${TILES}_actor_z_x_y_idx`])
    )

    const pyramids = await raw<{
      id: string
      variantKey: string
      lastOpenedAt: unknown
    }>(`select id, "variantKey", "lastOpenedAt" from "${PYRAMIDS}" order by id`)
    expect(pyramids).toEqual([
      { id: 'pyramid-built', variantKey: '', lastOpenedAt: null },
      { id: 'pyramid-other', variantKey: '', lastOpenedAt: null }
    ])

    expect(await tilesInTable()).toEqual(
      [
        { actorId: built, tileKey: '5:1:2', pyramidId: 'pyramid-built' },
        { actorId: built, tileKey: '5:1:3', pyramidId: 'pyramid-built' },
        { actorId: other, tileKey: '5:1:2', pyramidId: 'pyramid-other' }
      ]
        .map((tile) => ({ ...tile, pointCount: 7 }))
        .sort(byTile)
    )

    // Two variants of one actor now coexist, each keeping the same tile key.
    await sql`
      insert into ${sql.table(PYRAMIDS)}
        (id, "actorId", "variantKey", status, "createdAt", "updatedAt")
      values ('pyramid-built-2025', ${built}, 'yearly:2025:all', 'idle', ${NOW}, ${NOW})
    `.execute(testDb.db)
    await sql`
      insert into ${sql.table(TILES)}
        ("pyramidId", "actorId", "tileKey", z, x, y, version, "pointCount", "createdAt", "updatedAt")
      values ('pyramid-built-2025', ${built}, '5:1:2', 5, 1, 2, 1, 4, ${NOW}, ${NOW})
    `.execute(testDb.db)

    // ...but one actor still has one row per variant.
    await expect(
      sql`
        insert into ${sql.table(PYRAMIDS)}
          (id, "actorId", "variantKey", status, "createdAt", "updatedAt")
        values ('pyramid-built-dup', ${built}, '', 'idle', ${NOW}, ${NOW})
      `.execute(testDb.db)
    ).rejects.toThrow()

    // down keeps the full maps and drops the variant with its tiles.
    await down(testDb.db)
    expect(await columnsOf(PYRAMIDS)).not.toContain('variantKey')
    expect(await primaryKeyOf(TILES)).toEqual(['actorId', 'tileKey'])
    expect(
      (
        await raw<{ id: string }>(`select id from "${PYRAMIDS}" order by id`)
      ).map((row) => row.id)
    ).toEqual(['pyramid-built', 'pyramid-other'])
    expect(
      (await tilesInTable()).map(({ actorId, tileKey, pointCount }) => ({
        actorId,
        tileKey,
        pointCount
      }))
    ).toEqual(
      [
        { actorId: built, tileKey: '5:1:2', pointCount: 7 },
        { actorId: built, tileKey: '5:1:3', pointCount: 7 },
        { actorId: other, tileKey: '5:1:2', pointCount: 7 }
      ].sort(byTile)
    )
    expect(await indexesOf(TILES)).toEqual(
      expect.arrayContaining([
        `${TILES}_actor_version_idx`,
        `${TILES}_actor_z_x_y_idx`
      ])
    )

    // Back to the current schema for the rest of the suite.
    await up(testDb.db)
    expect(await primaryKeyOf(TILES)).toEqual(['pyramidId', 'tileKey'])
  })

  it.runIf(testDb.backend === 'sqlite')(
    'refuses the SQLite rebuild when another object depends on the tiles table',
    async () => {
      await sql`${sql.raw(
        `create view "tiles_watch" as select "tileKey" from "${TILES}"`
      )}`.execute(testDb.db)
      try {
        await expect(down(testDb.db)).rejects.toThrow(
          /Cannot rebuild fitness_route_heatmap_tiles: tiles_watch depend on it/
        )
      } finally {
        await sql`${sql.raw('drop view "tiles_watch"')}`.execute(testDb.db)
      }
    }
  )
})
