import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as appPasswordsMigration from '@/migrations/20261128160000_add_pds_app_passwords_and_sessions'
import * as refreshTokensMigration from '@/migrations/20261201222837_pds_session_refresh_tokens'

const TABLES = ['pds_app_passwords', 'pds_sessions']

describe('add_pds_app_passwords_and_sessions migration', () => {
  const { database, db, prepare, destroy } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await destroy()
  })

  const tableNames = async () =>
    (await db.introspection.getTables()).map((table) => table.name)

  it('rolls down and up cleanly, and up() is idempotent', async () => {
    // The later migration's table references pds_sessions: roll it down first.
    await refreshTokensMigration.down(db)
    await appPasswordsMigration.down(db)
    const afterDown = await tableNames()
    for (const table of TABLES) expect(afterDown).not.toContain(table)

    await appPasswordsMigration.up(db)
    await appPasswordsMigration.up(db)
    await refreshTokensMigration.up(db)
    const afterUp = await tableNames()
    for (const table of TABLES) expect(afterUp).toContain(table)
  })

  it('keeps app password names unique per DID, and allows a shared prefix', async () => {
    const row = {
      did: 'did:plc:migration',
      name: 'phone',
      passwordHash: 'hash',
      prefix: 'abcd'
    }
    await db
      .insertInto('pds_app_passwords')
      .values({ ...row, id: 'a1' })
      .execute()
    await expect(
      db
        .insertInto('pds_app_passwords')
        .values({ ...row, id: 'a2' })
        .execute()
    ).rejects.toThrow()
    await db
      .insertInto('pds_app_passwords')
      .values({ ...row, id: 'a3', name: 'tablet' })
      .execute()
  })
})
