import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as migration from '@/migrations/20261206120000_add_pds_oauth'

const TABLES = [
  'pds_oauth_requests',
  'pds_oauth_sessions',
  'pds_oauth_authorized_clients'
]

describe('pds oauth migration', () => {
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
  const columns = async (name: string) =>
    (await db.introspection.getTables())
      .find((table) => table.name === name)
      ?.columns.map((column) => column.name) ?? []

  it('creates the three tables with their columns', async () => {
    expect(await tableNames()).toEqual(expect.arrayContaining(TABLES))
    expect(await columns('pds_oauth_requests')).toEqual(
      expect.arrayContaining([
        'id',
        'domain',
        'clientId',
        'clientAuth',
        'parameters',
        'dpopJkt',
        'did',
        'codeHash',
        'codeExpiresAt',
        'expiresAt',
        'createdAt'
      ])
    )
    expect(await columns('pds_oauth_sessions')).toEqual(
      expect.arrayContaining([
        'id',
        'did',
        'domain',
        'clientId',
        'clientAuth',
        'scope',
        'dpopJkt',
        'refreshTokenHash',
        'refreshExpiresAt',
        'expiresAt',
        'createdAt',
        'updatedAt',
        'lastUsedAt'
      ])
    )
    expect(await columns('pds_oauth_authorized_clients')).toEqual(
      expect.arrayContaining([
        'did',
        'clientId',
        'scope',
        'createdAt',
        'updatedAt'
      ])
    )
  })

  it('rolls down and up cleanly, and up() is idempotent', async () => {
    await migration.down(db)
    expect(await tableNames()).not.toContain('pds_oauth_requests')
    expect(await tableNames()).not.toContain('pds_oauth_sessions')
    expect(await tableNames()).not.toContain('pds_oauth_authorized_clients')

    await migration.up(db)
    await migration.up(db)
    expect(await tableNames()).toEqual(expect.arrayContaining(TABLES))
  })

  it('round-trips a request, a session and an authorized client', async () => {
    const now = new Date()
    await db
      .insertInto('pds_repos')
      .values({
        did: 'did:plc:migration',
        actorId: 'actor-migration',
        domain: 'social.example',
        signingKey: 'key',
        signingKeyDid: 'did:key:migration'
      })
      .execute()
    await db
      .insertInto('pds_oauth_requests')
      .values({
        id: 'req-migration',
        domain: 'social.example',
        clientId: 'https://app.example/client.json',
        clientAuth: JSON.stringify({ method: 'none' }),
        parameters: JSON.stringify({ scope: 'atproto' }),
        dpopJkt: 'jkt',
        expiresAt: now
      })
      .execute()
    await db
      .insertInto('pds_oauth_sessions')
      .values({
        id: 'req-migration',
        did: 'did:plc:migration',
        domain: 'social.example',
        clientId: 'https://app.example/client.json',
        clientAuth: JSON.stringify({ method: 'none' }),
        scope: 'atproto',
        dpopJkt: 'jkt',
        refreshTokenHash: 'hash',
        refreshExpiresAt: now,
        expiresAt: now
      })
      .execute()
    await db
      .insertInto('pds_oauth_authorized_clients')
      .values({
        did: 'did:plc:migration',
        clientId: 'https://app.example/client.json',
        scope: 'atproto'
      })
      .execute()

    await expect(
      db
        .selectFrom('pds_oauth_requests')
        .select(['id', 'domain'])
        .where('id', '=', 'req-migration')
        .executeTakeFirst()
    ).resolves.toEqual({ id: 'req-migration', domain: 'social.example' })
    await expect(
      db
        .selectFrom('pds_oauth_sessions')
        .select(['id', 'scope'])
        .where('id', '=', 'req-migration')
        .executeTakeFirst()
    ).resolves.toEqual({ id: 'req-migration', scope: 'atproto' })
    await expect(
      db
        .selectFrom('pds_oauth_authorized_clients')
        .select(['did', 'scope'])
        .where('did', '=', 'did:plc:migration')
        .executeTakeFirst()
    ).resolves.toEqual({ did: 'did:plc:migration', scope: 'atproto' })
  })
})
