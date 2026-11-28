import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as clientSignInMigration from '@/migrations/20261128200000_add_bluesky_client_sign_in'

describe('add_bluesky_client_sign_in migration', () => {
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
    ).some((column) => column.name === 'blueskyClientSignIn')

  it('adds the column, keeps existing rows, and rolls down and up cleanly', async () => {
    await database.createServedDomain({ domain: 'run.example', status: 'on' })

    await clientSignInMigration.down(db)
    expect(await hasColumn()).toBe(false)
    // Calling down() again is idempotent.
    await clientSignInMigration.down(db)
    const kept = await db
      .selectFrom('domains')
      .select('domain')
      .where('domain', '=', 'run.example')
      .executeTakeFirst()
    expect(kept?.domain).toBe('run.example')

    await clientSignInMigration.up(db)
    await clientSignInMigration.up(db)
    expect(await hasColumn()).toBe(true)
  })

  it('stores true, false and null (not set)', async () => {
    await expect(
      database.getServedDomain({ domain: 'run.example' })
    ).resolves.toMatchObject({ blueskyClientSignIn: null })

    for (const value of [true, false, null]) {
      await database.updateServedDomain({
        domain: 'run.example',
        blueskyClientSignIn: value
      })
      await expect(
        database.getServedDomain({ domain: 'run.example' })
      ).resolves.toMatchObject({ blueskyClientSignIn: value })
    }
  })
})
