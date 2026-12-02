import { sql } from 'kysely'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as refreshTokensMigration from '@/migrations/20261201222837_pds_session_refresh_tokens'

const TABLE = 'pds_session_refresh_tokens'

describe('pds_session_refresh_tokens migration', () => {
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
  const sessionColumns = async () =>
    (await db.introspection.getTables())
      .find((table) => table.name === 'pds_sessions')
      ?.columns.map((column) => column.name) ?? []

  const insertSession = (id: string, currentRefreshJti: string) =>
    db
      .insertInto('pds_sessions')
      .values({
        id,
        did: 'did:plc:migration',
        appPasswordId: 'app-password',
        currentRefreshJti,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000)
      })
      .execute()

  it('rolls down and up cleanly, and up() is idempotent', async () => {
    await refreshTokensMigration.down(db)
    expect(await tableNames()).not.toContain(TABLE)
    expect(await sessionColumns()).toEqual(
      expect.arrayContaining([
        'previousRefreshJti',
        'previousRefreshGraceExpiresAt'
      ])
    )

    await refreshTokensMigration.up(db)
    await refreshTokensMigration.up(db)
    expect(await tableNames()).toContain(TABLE)
    // The old slot stays: this release still writes and reads it while a deploy rolls out.
    expect(await sessionColumns()).toEqual(
      expect.arrayContaining([
        'previousRefreshJti',
        'previousRefreshGraceExpiresAt'
      ])
    )
  })

  it("carries a session's previous refresh token into the new table, and back down", async () => {
    await refreshTokensMigration.down(db)
    const graceExpiresAt = new Date(Date.now() + 60 * 60 * 1000)
    await insertSession('carried', 'current-jti')
    await insertSession('no-previous', 'other-jti')
    await sql`update pds_sessions set ${sql.ref('previousRefreshJti')} = ${'previous-jti'}, ${sql.ref('previousRefreshGraceExpiresAt')} = ${graceExpiresAt} where id = ${'carried'}`.execute(
      db
    )

    await refreshTokensMigration.up(db)
    await refreshTokensMigration.up(db)
    const rows = await db
      .selectFrom(TABLE)
      .select(['jti', 'sessionId', 'nextJti'])
      .execute()
    expect(rows).toEqual([
      { jti: 'previous-jti', sessionId: 'carried', nextJti: 'current-jti' }
    ])
    await expect(
      database.getPdsReplacedRefreshToken({
        sessionId: 'carried',
        jti: 'previous-jti'
      })
    ).resolves.toEqual({
      jti: 'previous-jti',
      sessionId: 'carried',
      nextJti: 'current-jti',
      graceExpiresAt: graceExpiresAt.getTime()
    })

    await refreshTokensMigration.down(db)
    const restored = await sql<{
      id: string
      previousRefreshJti: string | null
    }>`select id, ${sql.ref('previousRefreshJti')} from pds_sessions order by id`.execute(
      db
    )
    expect(restored.rows).toEqual([
      { id: 'carried', previousRefreshJti: 'previous-jti' },
      { id: 'no-previous', previousRefreshJti: null }
    ])
    await refreshTokensMigration.up(db)
    await db.deleteFrom('pds_sessions').execute()
  })

  it("deletes a session's replaced tokens with the session", async () => {
    await insertSession('cascade', 'cascade-current')
    await db
      .insertInto(TABLE)
      .values({
        jti: 'cascade-replaced',
        sessionId: 'cascade',
        nextJti: 'cascade-current',
        graceExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        createdAt: new Date()
      })
      .execute()

    await db.deleteFrom('pds_sessions').where('id', '=', 'cascade').execute()
    expect(
      await db
        .selectFrom(TABLE)
        .select('jti')
        .where('sessionId', '=', 'cascade')
        .execute()
    ).toEqual([])
  })
})
