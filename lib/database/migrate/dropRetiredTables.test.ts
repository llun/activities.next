import type { Kysely } from 'kysely'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { down, up } from '@/migrations/20261219080000_drop_retired_tables'

const RETIRED_TABLES = [
  'collections',
  'collection_members',
  'collection_timeline',
  'auth_codes',
  'clients',
  'tokens',
  'legacy_fitness_heatmap_media_cleanup'
]

// The migration drops the retired tables and `reports.collectionIds`, and
// deletes the retired collection notifications; `down` brings the tables and
// the column back empty.
describe('20261219080000_drop_retired_tables', () => {
  const testDb = createTestDatabase()
  // The generated `DB` no longer describes the dropped tables.
  // oxlint-disable-next-line typescript/no-explicit-any
  const anyDb = () => testDb.db as unknown as Kysely<any>

  beforeAll(async () => {
    await testDb.prepare()
    await testDb.database.migrate()
  })

  afterAll(async () => {
    await testDb.destroy()
  })

  const tableNames = async () =>
    new Set(
      (await testDb.db.introspection.getTables()).map((table) => table.name)
    )

  const reportColumns = async () =>
    (await testDb.db.introspection.getTables())
      .find((table) => table.name === 'reports')
      ?.columns.map((column) => column.name) ?? []

  const presentRetiredTables = async () => {
    const names = await tableNames()
    return RETIRED_TABLES.filter((table) => names.has(table))
  }

  const seedRetiredRows = async () => {
    const db = anyDb()
    await db
      .insertInto('collections')
      .values({ id: 'collection-1', ownerActorId: 'owner', title: 'Title' })
      .execute()
    await db
      .insertInto('collection_members')
      .values({ id: 'member-1', collectionSeq: 1, targetActorId: 'target' })
      .execute()
    await db
      .insertInto('collection_timeline')
      .values({
        collectionSeq: 1,
        memberSeq: 1,
        statusId: 'status',
        sortKey: 1
      })
      .execute()
    await db
      .insertInto('clients')
      .values({ id: 'client', name: 'App' })
      .execute()
    await db.insertInto('tokens').values({ accessToken: 'token' }).execute()
    await db.insertInto('auth_codes').values({ code: 'code' }).execute()
    await db
      .insertInto('legacy_fitness_heatmap_media_cleanup')
      .values({ actorId: 'actor', imagePath: 'path', createdAt: new Date() })
      .execute()
    await db
      .insertInto('reports')
      .values({
        id: 'report-1',
        actorId: 'reporter',
        targetActorId: 'target',
        collectionIds: '["collection-1"]'
      })
      .execute()
    await db
      .insertInto('notifications')
      .values(
        ['added_to_collection', 'collection_update', 'like'].map((type) => ({
          id: `notification-${type}`,
          actorId: 'recipient',
          type,
          sourceActorId: 'source'
        }))
      )
      .execute()
  }

  it('drops the tables and the column, keeps other rows, and runs both ways', async () => {
    // The test schema is already past the migration.
    expect(await presentRetiredTables()).toEqual([])
    expect(await reportColumns()).not.toContain('collectionIds')

    await down(testDb.db)
    expect(await presentRetiredTables()).toEqual(RETIRED_TABLES)
    expect(await reportColumns()).toContain('collectionIds')

    await seedRetiredRows()

    await up(testDb.db)
    expect(await presentRetiredTables()).toEqual([])
    expect(await reportColumns()).not.toContain('collectionIds')
    expect(
      await testDb.db.selectFrom('reports').select('id').execute()
    ).toEqual([{ id: 'report-1' }])
    expect(
      await testDb.db
        .selectFrom('notifications')
        .select(['id', 'type'])
        .where('actorId', '=', 'recipient')
        .execute()
    ).toEqual([{ id: 'notification-like', type: 'like' }])

    // Safe to run twice.
    await up(testDb.db)
    expect(await presentRetiredTables()).toEqual([])

    // `down` re-creates the tables empty; the column takes its default.
    await down(testDb.db)
    for (const table of RETIRED_TABLES) {
      const rows = await anyDb().selectFrom(table).selectAll().execute()
      expect(rows).toEqual([])
    }
    expect(
      await anyDb()
        .selectFrom('reports')
        .select('collectionIds')
        .where('id', '=', 'report-1')
        .executeTakeFirstOrThrow()
    ).toEqual({ collectionIds: '[]' })
    // And it is safe to run twice too.
    await down(testDb.db)

    await up(testDb.db)
    expect(await presentRetiredTables()).toEqual([])

    await testDb.db.deleteFrom('reports').execute()
    await testDb.db
      .deleteFrom('notifications')
      .where('actorId', '=', 'recipient')
      .execute()
  })
})
