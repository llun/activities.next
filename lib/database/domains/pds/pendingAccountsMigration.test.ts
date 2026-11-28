import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as pendingAccountsMigration from '@/migrations/20261128150000_add_pds_pending_accounts'

describe('add_pds_pending_accounts migration', () => {
  const { database, db, prepare, destroy } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await destroy()
  })

  const hasTable = async () =>
    (await db.introspection.getTables()).some(
      (table) => table.name === 'pds_pending_accounts'
    )

  it('creates the table, and rolls down and up cleanly', async () => {
    expect(await hasTable()).toBe(true)
    await pendingAccountsMigration.down(db)
    expect(await hasTable()).toBe(false)
    await pendingAccountsMigration.up(db)
    // Calling up() again is idempotent.
    await pendingAccountsMigration.up(db)
    expect(await hasTable()).toBe(true)
  })
})
