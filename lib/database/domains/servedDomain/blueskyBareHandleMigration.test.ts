import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as bareHandleMigration from '@/migrations/20261128133000_add_bluesky_bare_handle_actor'

describe('add_bluesky_bare_handle_actor migration', () => {
  const { database, db, prepare, destroy } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await destroy()
  })

  const hasColumn = async () =>
    (
      (await db.introspection.getTables()).find(
        (table) => table.name === 'domains'
      )?.columns ?? []
    ).some((column) => column.name === 'blueskyBareHandleActorId')

  it('adds the column, keeps existing rows, and rolls down and up cleanly', async () => {
    await database.createServedDomain({ domain: 'run.example', status: 'on' })

    await bareHandleMigration.down(db)
    expect(await hasColumn()).toBe(false)
    expect(
      await db
        .selectFrom('domains')
        .select('domain')
        .where('domain', '=', 'run.example')
        .executeTakeFirst()
    ).toMatchObject({ domain: 'run.example' })

    await bareHandleMigration.up(db)
    // Calling up() again is idempotent.
    await bareHandleMigration.up(db)
    expect(await hasColumn()).toBe(true)
  })

  it('stores, reads and clears the holder', async () => {
    await database.updateServedDomain({
      domain: 'run.example',
      blueskyBareHandleActorId: 'https://other.example/users/ana'
    })
    await expect(
      database.getServedDomain({ domain: 'run.example' })
    ).resolves.toMatchObject({
      blueskyBareHandleActorId: 'https://other.example/users/ana'
    })

    await database.updateServedDomain({
      domain: 'run.example',
      blueskyBareHandleActorId: null
    })
    await expect(
      database.getServedDomain({ domain: 'run.example' })
    ).resolves.toMatchObject({ blueskyBareHandleActorId: null })
  })
})
