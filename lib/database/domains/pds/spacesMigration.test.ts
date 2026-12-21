import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as migration from '@/migrations/20261220210253_add_pds_spaces'

const TABLES = [
  'pds_spaces',
  'pds_space_records',
  'pds_space_record_oplog',
  'pds_space_record_blobs'
]
const KEM_COLUMNS = ['kemKey', 'kemKeyDid', 'kemPublishedAt']

describe('pds spaces migration', () => {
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

  it('creates the space tables and the KEM columns', async () => {
    expect(await tableNames()).toEqual(expect.arrayContaining(TABLES))
    expect(await columns('pds_repos')).toEqual(
      expect.arrayContaining(KEM_COLUMNS)
    )
    expect(await columns('pds_spaces')).toEqual(
      expect.arrayContaining([
        'id',
        'did',
        'uri',
        'authorityDid',
        'spaceType',
        'skey',
        'policy',
        'setHash',
        'rev',
        'createdAt',
        'deletedAt'
      ])
    )
    expect(await columns('pds_space_records')).toEqual(
      expect.arrayContaining([
        'spaceId',
        'did',
        'path',
        'collection',
        'rkey',
        'cid',
        'value',
        'repoRev',
        'indexedAt'
      ])
    )
    expect(await columns('pds_space_record_oplog')).toEqual(
      expect.arrayContaining([
        'spaceId',
        'rev',
        'idx',
        'collection',
        'rkey',
        'cid',
        'prev',
        'createdAt'
      ])
    )
    expect(await columns('pds_space_record_blobs')).toEqual(
      expect.arrayContaining(['did', 'spaceId', 'path', 'blobCid'])
    )
  })

  it('rolls down and up cleanly, and up() is idempotent', async () => {
    await db
      .insertInto('pds_repos')
      .values({
        did: 'did:plc:spacesmigration',
        actorId: 'actor-spaces-migration',
        domain: 'social.example',
        signingKey: 'key',
        signingKeyDid: 'did:key:spaces'
      })
      .execute()

    await migration.down(db)
    const afterDown = await tableNames()
    for (const table of TABLES) {
      expect(afterDown).not.toContain(table)
    }
    const repoColumns = await columns('pds_repos')
    for (const column of KEM_COLUMNS) {
      expect(repoColumns).not.toContain(column)
    }
    // The repo row survives the column drop.
    await expect(
      db
        .selectFrom('pds_repos')
        .select('did')
        .where('did', '=', 'did:plc:spacesmigration')
        .executeTakeFirst()
    ).resolves.toEqual({ did: 'did:plc:spacesmigration' })

    await migration.up(db)
    await migration.up(db)
    expect(await tableNames()).toEqual(expect.arrayContaining(TABLES))
    expect(await columns('pds_repos')).toEqual(
      expect.arrayContaining(KEM_COLUMNS)
    )
  })

  it('round-trips a space, a record, an op and a blob reference', async () => {
    const now = new Date()
    const space = await db
      .insertInto('pds_spaces')
      .values({
        did: 'did:plc:spacesmigration',
        uri: 'at:space/did:plc:spacesmigration/com.example.space/self',
        authorityDid: 'did:plc:spacesmigration',
        spaceType: 'com.example.space',
        skey: 'self',
        setHash: Buffer.alloc(2048, 1),
        createdAt: now
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    expect(Number(space.id)).toBeGreaterThan(0)

    await db
      .insertInto('pds_space_records')
      .values({
        spaceId: space.id,
        did: 'did:plc:spacesmigration',
        path: 'com.example.note/abc',
        collection: 'com.example.note',
        rkey: 'abc',
        cid: 'bafyrecord',
        value: Buffer.from([0xa1, 0x61, 0x61, 0x01]),
        repoRev: '3kaaaaaaaaaaa',
        indexedAt: now
      })
      .execute()
    await db
      .insertInto('pds_space_record_oplog')
      .values({
        spaceId: space.id,
        rev: '3kaaaaaaaaaaa',
        idx: 0,
        collection: 'com.example.note',
        rkey: 'abc',
        cid: 'bafyrecord',
        prev: null,
        createdAt: now
      })
      .execute()
    await db
      .insertInto('pds_space_record_blobs')
      .values({
        did: 'did:plc:spacesmigration',
        spaceId: space.id,
        path: 'com.example.note/abc',
        blobCid: 'bafyblob'
      })
      .execute()

    const stored = await db
      .selectFrom('pds_spaces')
      .select(['setHash', 'rev'])
      .where('id', '=', space.id)
      .executeTakeFirstOrThrow()
    expect(Buffer.from(stored.setHash as Uint8Array)).toEqual(
      Buffer.alloc(2048, 1)
    )
    expect(stored.rev).toBeNull()
    const record = await db
      .selectFrom('pds_space_records')
      .select('value')
      .where('spaceId', '=', space.id)
      .executeTakeFirstOrThrow()
    expect(Buffer.from(record.value)).toEqual(
      Buffer.from([0xa1, 0x61, 0x61, 0x01])
    )

    // One row per (did, uri).
    await expect(
      db
        .insertInto('pds_spaces')
        .values({
          did: 'did:plc:spacesmigration',
          uri: 'at:space/did:plc:spacesmigration/com.example.space/self',
          authorityDid: 'did:plc:spacesmigration',
          spaceType: 'com.example.space',
          skey: 'self',
          createdAt: now
        })
        .execute()
    ).rejects.toThrow()
  })
})
