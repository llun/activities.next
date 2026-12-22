import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as migration from '@/migrations/20261222141111_add_pds_space_hosting'

const COLUMNS = {
  pds_space_members: [
    'spaceId',
    'memberDid',
    'canRead',
    'canWrite',
    'createdAt'
  ],
  pds_space_writers: [
    'spaceId',
    'writerDid',
    'repoRev',
    'data',
    'spaceRev',
    'removedAt'
  ],
  pds_space_notify_registrations: [
    'id',
    'spaceId',
    'registrationKey',
    'endpoint',
    'token',
    'expiresAt',
    'expiryNotified',
    'pendingNotice',
    'noticeAttempts',
    'noticeUntil'
  ],
  pds_space_revoked_credentials: ['credentialKey', 'expiresAt']
}
const TABLES = Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]

const KEY = 'k'.repeat(43)

describe('pds space hosting migration', () => {
  const { database, db, prepare, destroy } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await destroy()
  })

  const spaceTables = async () =>
    new Map(
      (await db.introspection.getTables())
        .filter(({ name }) => /^pds_space/.test(name))
        .map(({ name, columns }) => [
          name,
          columns.map((column) => column.name)
        ])
    )

  const expectTables = async () => {
    const tables = await spaceTables()
    for (const table of TABLES) {
      expect([...(tables.get(table) ?? [])].sort(), table).toEqual(
        [...COLUMNS[table]].sort()
      )
    }
  }

  it('creates the four tables', expectTables)

  it('rolls down and up cleanly, and both are safe to run twice', async () => {
    const before = [...(await spaceTables()).keys()].sort()

    await migration.down(db)
    await migration.down(db)
    // Only the four go: the spaces themselves stay.
    expect([...(await spaceTables()).keys()].sort()).toEqual(
      before.filter((name) => !(TABLES as string[]).includes(name))
    )

    await migration.up(db)
    await migration.up(db)
    expect([...(await spaceTables()).keys()].sort()).toEqual(before)
    await expectTables()
  })

  it('round-trips members, in byte order of the DID', async () => {
    const dids = ['did:web:b.example', 'did:plc:aa', 'did:web:B.example']
    for (const memberDid of dids) {
      await db
        .insertInto('pds_space_members')
        .values({ spaceId: 1, memberDid, canRead: true, canWrite: false })
        .execute()
    }
    const rows = await db
      .selectFrom('pds_space_members')
      .selectAll()
      .where('spaceId', '=', 1)
      .orderBy('memberDid', 'asc')
      .execute()
    expect(rows.map((row) => row.memberDid)).toEqual([
      'did:plc:aa',
      'did:web:B.example',
      'did:web:b.example'
    ])
    expect(Boolean(rows[0].canRead)).toBe(true)
    expect(Boolean(rows[0].canWrite)).toBe(false)
    expect(Number(rows[0].createdAt)).toBeGreaterThan(0)

    // One row per (space, member).
    await expect(
      db
        .insertInto('pds_space_members')
        .values({
          spaceId: 1,
          memberDid: dids[0],
          canRead: true,
          canWrite: true
        })
        .execute()
    ).rejects.toThrow()
  })

  it('round-trips a writer', async () => {
    const writer = {
      spaceId: 1,
      writerDid: 'did:plc:writer',
      repoRev: '3kaaaaaaaaaa2',
      data: Buffer.alloc(32, 0xfe),
      spaceRev: '3kaaaaaaaaaa3'
    }
    await db.insertInto('pds_space_writers').values(writer).execute()
    const row = await db
      .selectFrom('pds_space_writers')
      .selectAll()
      .where('spaceId', '=', 1)
      .executeTakeFirstOrThrow()
    expect(Buffer.from(row.data)).toEqual(writer.data)
    expect(row).toMatchObject({
      writerDid: writer.writerDid,
      repoRev: writer.repoRev,
      spaceRev: writer.spaceRev,
      removedAt: null
    })
    await expect(
      db.insertInto('pds_space_writers').values(writer).execute()
    ).rejects.toThrow()
  })

  it('takes the longest endpoint and token, once per space and key', async () => {
    const registration = {
      spaceId: 1,
      registrationKey: KEY,
      endpoint: `https://sync.example/${'e'.repeat(2027)}`,
      token: 't'.repeat(512),
      expiresAt: new Date()
    }
    expect(registration.endpoint).toHaveLength(2048)
    await db
      .insertInto('pds_space_notify_registrations')
      .values(registration)
      .execute()
    const row = await db
      .selectFrom('pds_space_notify_registrations')
      .selectAll()
      .where('spaceId', '=', 1)
      .executeTakeFirstOrThrow()
    expect(Number(row.id)).toBeGreaterThan(0)
    expect(row).toMatchObject({
      registrationKey: KEY,
      endpoint: registration.endpoint,
      token: registration.token,
      pendingNotice: null,
      noticeAttempts: 0,
      noticeUntil: null
    })
    expect(Boolean(row.expiryNotified)).toBe(false)

    await expect(
      db
        .insertInto('pds_space_notify_registrations')
        .values(registration)
        .execute()
    ).rejects.toThrow()
    // The same endpoint and token may register for another space.
    await db
      .insertInto('pds_space_notify_registrations')
      .values({ ...registration, spaceId: 2 })
      .execute()
  })

  it('stores a revoked credential once', async () => {
    const revoked = { credentialKey: KEY, expiresAt: new Date() }
    await db
      .insertInto('pds_space_revoked_credentials')
      .values(revoked)
      .execute()
    await expect(
      db.insertInto('pds_space_revoked_credentials').values(revoked).execute()
    ).rejects.toThrow()
  })
})
