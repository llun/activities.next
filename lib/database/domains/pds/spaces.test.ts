import type { CommitPdsSpaceWriteParams } from '@/lib/database/domains/pds/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'

// The space domain and the privacy split it makes in the blob queries: a blob
// that only a space record names is in use (kept, counted, never pruned) but
// never public.

const SPACE_TABLES = [
  'pds_spaces',
  'pds_space_records',
  'pds_space_record_oplog',
  'pds_space_record_blobs',
  'pds_space_members',
  'pds_space_writers',
  'pds_space_notify_registrations'
] as const

// Keyed by the space alone, with no `did` column.
const TABLES_BY_SPACE = [
  'pds_space_record_oplog',
  'pds_space_members',
  'pds_space_writers',
  'pds_space_notify_registrations'
] as const
type TableBySpace = (typeof TABLES_BY_SPACE)[number]
const isTableBySpace = (table: string): table is TableBySpace =>
  (TABLES_BY_SPACE as readonly string[]).includes(table)

const SET_HASH = new Uint8Array(2048).fill(7)

describe('PDS spaces database domain', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  let repoCount = 0
  const createRepo = async () => {
    repoCount += 1
    const did = `did:plc:spaces${String(repoCount).padStart(18, '0')}`
    await database.createPdsRepo({
      did,
      actorId: `https://spaces.example/users/u${repoCount}`,
      domain: 'spaces.example',
      signingKey: `v1:signing-${repoCount}`,
      signingKeyDid: `did:key:zQ3shSpaces${repoCount}`
    })
    return did
  }

  const spaceUri = (did: string, type: string, skey: string) =>
    `at:space/${did}/${type}/${skey}`

  const createSpace = async (
    did: string,
    type = 'com.example.space',
    skey = 'self'
  ) => {
    const result = await database.createPdsSpace({
      did,
      uri: spaceUri(did, type, skey),
      authorityDid: did,
      spaceType: type,
      skey,
      policy: JSON.stringify({ $type: 'com.atproto.personalspace.policy' })
    })
    expect(result.created).toBe(true)
    return result.space
  }

  const writeRecord = async (
    did: string,
    spaceId: number,
    {
      expectedRev,
      rev,
      collection = 'com.example.note',
      rkey,
      cid,
      prev = null,
      blobCids
    }: {
      expectedRev: string | null
      rev: string
      collection?: string
      rkey: string
      cid: string | null
      prev?: string | null
      blobCids?: string[]
    }
  ) =>
    database.commitPdsSpaceWrite({
      did,
      space: { id: spaceId },
      expectedRev,
      rev,
      setHash: SET_HASH,
      ops: [
        {
          collection,
          rkey,
          cid,
          prev,
          ...(cid === null ? {} : { value: Buffer.from(`value-${cid}`) }),
          blobCids
        }
      ]
    })

  const createBlob = (did: string, cid: string, size = 10) =>
    database.createPdsBlob({
      did,
      cid,
      mimeType: 'image/png',
      size,
      storageKey: `pds-blobs/${did}/${cid}`,
      createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000)
    })

  const countSpaceRows = async (did: string, spaceIds: number[]) => {
    const counts: Record<string, number> = {}
    for (const table of SPACE_TABLES) {
      const rows = isTableBySpace(table)
        ? spaceIds.length === 0
          ? []
          : await db
              .selectFrom(table)
              .select('spaceId')
              .where('spaceId', 'in', spaceIds)
              .execute()
        : await db
            .selectFrom(table)
            .select('did')
            .where('did', '=', did)
            .execute()
      counts[table] = rows.length
    }
    return counts
  }

  const REGISTRATION_EXPIRES_AT = Date.now() + 10 * 60 * 1000

  // What the space's authority keeps about the accounts and sync services it
  // shares the space with.
  const seedSharing = async (spaceId: number) => {
    await db
      .insertInto('pds_space_members')
      .values({
        spaceId,
        memberDid: 'did:plc:member',
        canRead: true,
        canWrite: true
      })
      .execute()
    await db
      .insertInto('pds_space_writers')
      .values({
        spaceId,
        writerDid: 'did:plc:member',
        repoRev: '3kaaaaaaaaaa2',
        data: Buffer.alloc(32, 1),
        spaceRev: '3kaaaaaaaaaa2'
      })
      .execute()
    await db
      .insertInto('pds_space_notify_registrations')
      .values({
        spaceId,
        registrationKey: 'k'.repeat(43),
        endpoint: 'https://sync.example',
        token: 'token',
        expiresAt: new Date(REGISTRATION_EXPIRES_AT),
        pendingNotice: 'registrationExpired',
        noticeAttempts: 3,
        noticeUntil: new Date(REGISTRATION_EXPIRES_AT)
      })
      .execute()
  }

  describe('KEM key columns', () => {
    it('stores one key, reads it back, and refuses a second or a deleted repo', async () => {
      const did = await createRepo()
      expect(await database.getPdsRepoKemKey({ did })).toBeNull()
      expect(
        await database.setPdsRepoKemKey({
          did,
          kemKey: 'v1:kem-a',
          kemKeyDid: 'did:key:zDnaeA'
        })
      ).toBe(true)
      expect(
        await database.setPdsRepoKemKey({
          did,
          kemKey: 'v1:kem-b',
          kemKeyDid: 'did:key:zDnaeB'
        })
      ).toBe(false)
      expect(await database.getPdsRepoKemKey({ did })).toEqual({
        kemKey: 'v1:kem-a',
        kemKeyDid: 'did:key:zDnaeA',
        kemPublishedAt: null
      })
      // Never on the public repo shape.
      const repo = await database.getPdsRepo({ did })
      expect(repo && 'kemKey' in repo).toBe(false)

      const deleted = await createRepo()
      await database.updatePdsRepoStatus({ did: deleted, status: 'deleted' })
      expect(
        await database.setPdsRepoKemKey({
          did: deleted,
          kemKey: 'v1:kem-c',
          kemKeyDid: 'did:key:zDnaeC'
        })
      ).toBe(false)
    })

    it('records a published key with its operation and event, for this key and a live repo only', async () => {
      const did = await createRepo()
      await database.setPdsRepoKemKey({
        did,
        kemKey: 'v1:kem-a',
        kemKeyDid: 'did:key:zDnaeA'
      })
      const publish = (kemKeyDid: string) =>
        database.publishPdsRepoKemKey({
          did,
          kemKeyDid,
          plcOperation: '{"published":true}',
          event: { type: 'identity', payload: new Uint8Array([1]) }
        })
      const events = () => database.listPdsEvents({ did, limit: 10 })

      expect(await publish('did:key:zDnaeB')).toBe(false)
      expect(
        (await database.getPdsRepoKemKey({ did }))!.kemPublishedAt
      ).toBeNull()
      expect(await events()).toEqual([])

      const before = Date.now()
      expect(await publish('did:key:zDnaeA')).toBe(true)
      const { kemPublishedAt } = (await database.getPdsRepoKemKey({ did }))!
      expect(kemPublishedAt).toEqual(expect.any(Number))
      expect(kemPublishedAt).toBeGreaterThanOrEqual(before - 1_000)
      expect(kemPublishedAt).toBeLessThanOrEqual(Date.now() + 1_000)
      expect((await database.getPdsRepo({ did }))!.plcOperation).toBe(
        '{"published":true}'
      )
      expect(await events()).toMatchObject([{ did, type: 'identity' }])

      await database.updatePdsRepoStatus({ did, status: 'deleted' })
      expect(await publish('did:key:zDnaeA')).toBe(false)
      expect(await events()).toHaveLength(1)
    })
  })

  describe('spaces', () => {
    it('creates once, lists live spaces in uri order, filters and pages', async () => {
      const did = await createRepo()
      const a = await createSpace(did, 'com.example.alpha', 'one')
      await createSpace(did, 'com.example.alpha', 'two')
      await createSpace(did, 'com.example.beta', 'one')

      const again = await database.createPdsSpace({
        did,
        uri: a.uri,
        authorityDid: did,
        spaceType: 'com.example.alpha',
        skey: 'one'
      })
      expect(again).toMatchObject({ created: false, space: { id: a.id } })

      expect(a).toMatchObject({
        did,
        authorityDid: did,
        spaceType: 'com.example.alpha',
        skey: 'one',
        setHash: null,
        rev: null,
        deletedAt: null
      })

      const page1 = await database.listPdsSpaces({ did, limit: 2 })
      expect(page1.spaces.map((space) => space.skey)).toEqual(['one', 'two'])
      expect(page1.cursor).toBe(spaceUri(did, 'com.example.alpha', 'two'))
      const page2 = await database.listPdsSpaces({
        did,
        limit: 2,
        cursor: page1.cursor
      })
      expect(page2.spaces.map((space) => space.spaceType)).toEqual([
        'com.example.beta'
      ])
      expect(page2.cursor).toBeUndefined()

      const beta = await database.listPdsSpaces({
        did,
        spaceType: 'com.example.beta'
      })
      expect(beta.spaces).toHaveLength(1)
      expect(
        (
          await database.listPdsSpaces({
            did,
            authorityDid: 'did:plc:someoneelse'
          })
        ).spaces
      ).toEqual([])

      expect(
        await database.configurePdsSpace({
          did,
          spaceId: a.id,
          policy: '{"$type":"x"}',
          nextSpaceRev: () => 'unused'
        })
      ).toEqual({ configured: true, updates: [] })
      expect((await database.getPdsSpace({ did, uri: a.uri }))?.policy).toBe(
        '{"$type":"x"}'
      )
    })

    it('commits as a compare-and-set on rev and keeps records in path byte order', async () => {
      const did = await createRepo()
      const space = await createSpace(did)

      const first = await database.commitPdsSpaceWrite({
        did,
        space: { id: space.id },
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        setHash: SET_HASH,
        ops: [
          {
            collection: 'a.b',
            rkey: 'x',
            cid: 'bafy-ab',
            prev: null,
            value: Buffer.from('ab')
          },
          {
            collection: 'a.b.c',
            rkey: 'x',
            cid: 'bafy-abc',
            prev: null,
            value: Buffer.from('abc')
          },
          {
            collection: 'a.b',
            rkey: 'y',
            cid: 'bafy-ab-y',
            prev: null,
            value: Buffer.from('aby')
          }
        ]
      })
      expect(first).toEqual({
        committed: true,
        spaceId: space.id,
        update: null,
        isWriterUnanswered: false,
        deletedBlobStorageKeys: []
      })

      // A stale expected rev writes nothing.
      expect(
        await writeRecord(did, space.id, {
          expectedRev: null,
          rev: '3kaaaaaaaaaa3',
          rkey: 'z',
          cid: 'bafy-stale'
        })
      ).toEqual({ committed: false, reason: 'conflict' })
      expect(
        await database.getPdsSpaceRecord({
          spaceId: space.id,
          collection: 'com.example.note',
          rkey: 'z'
        })
      ).toBeNull()

      const stored = await database.getPdsSpace({ did, uri: space.uri })
      expect(stored?.rev).toBe('3kaaaaaaaaaa2')
      expect(stored?.setHash).toEqual(Buffer.from(SET_HASH))

      // '.' sorts before '/', so `a.b.c/x` comes before `a.b/x`.
      const all = await database.listPdsSpaceRecords({ spaceId: space.id })
      expect(all.records.map((r) => `${r.collection}/${r.rkey}`)).toEqual([
        'a.b.c/x',
        'a.b/x',
        'a.b/y'
      ])
      expect(all.records[0].value).toEqual(Buffer.from('abc'))

      const ab = await database.listPdsSpaceRecords({
        spaceId: space.id,
        collection: 'a.b',
        limit: 1,
        excludeValues: true
      })
      expect(ab.records.map((r) => r.rkey)).toEqual(['x'])
      expect(ab.records[0].value).toBeUndefined()
      const abNext = await database.listPdsSpaceRecords({
        spaceId: space.id,
        collection: 'a.b',
        cursor: ab.cursor
      })
      expect(abNext.records.map((r) => r.rkey)).toEqual(['y'])

      const ops = await database.listPdsSpaceRecordOps({
        spaceId: space.id,
        limit: 2
      })
      expect(ops.ops.map((op) => [op.idx, op.collection, op.cid])).toEqual([
        [0, 'a.b', 'bafy-ab'],
        [1, 'a.b.c', 'bafy-abc']
      ])
      expect(ops.cursor).toEqual({ rev: '3kaaaaaaaaaa2', idx: 1 })
      const opsNext = await database.listPdsSpaceRecordOps({
        spaceId: space.id,
        after: ops.cursor
      })
      expect(opsNext.ops.map((op) => op.cid)).toEqual(['bafy-ab-y'])

      // Update then delete.
      await writeRecord(did, space.id, {
        expectedRev: '3kaaaaaaaaaa2',
        rev: '3kaaaaaaaaaa4',
        collection: 'a.b',
        rkey: 'x',
        cid: 'bafy-ab-2',
        prev: 'bafy-ab'
      })
      await writeRecord(did, space.id, {
        expectedRev: '3kaaaaaaaaaa4',
        rev: '3kaaaaaaaaaa5',
        collection: 'a.b',
        rkey: 'y',
        cid: null,
        prev: 'bafy-ab-y'
      })
      expect(
        (await database.listPdsSpaceRecords({ spaceId: space.id })).records.map(
          (r) => `${r.collection}/${r.rkey}=${r.cid}`
        )
      ).toEqual(['a.b.c/x=bafy-abc', 'a.b/x=bafy-ab-2'])
      const since = await database.listPdsSpaceRecordOps({
        spaceId: space.id,
        since: '3kaaaaaaaaaa2'
      })
      expect(since.ops.map((op) => [op.rev, op.cid, op.prev])).toEqual([
        ['3kaaaaaaaaaa4', 'bafy-ab-2', 'bafy-ab'],
        ['3kaaaaaaaaaa5', null, 'bafy-ab-y']
      ])

      // Clearing empties the space and its oplog in one commit.
      await database.commitPdsSpaceWrite({
        did,
        space: { id: space.id },
        expectedRev: '3kaaaaaaaaaa5',
        rev: '3kaaaaaaaaaa6',
        setHash: SET_HASH,
        ops: [],
        clear: { keep: [] }
      })
      expect(
        (await database.listPdsSpaceRecords({ spaceId: space.id })).records
      ).toEqual([])
      expect(
        (await database.listPdsSpaceRecordOps({ spaceId: space.id })).ops
      ).toEqual([])
    })

    it('prunes old ops', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      await database.commitPdsSpaceWrite({
        did,
        space: { id: space.id },
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        setHash: SET_HASH,
        ops: [
          {
            collection: 'com.example.note',
            rkey: 'old',
            cid: 'bafy-old',
            prev: null,
            value: Buffer.from('old')
          }
        ],
        now: new Date('2026-01-01T00:00:00Z')
      })
      expect(
        await database.deletePdsSpaceRecordOpsBefore({
          before: new Date('2026-01-02T00:00:00Z')
        })
      ).toBeGreaterThanOrEqual(1)
      expect(
        (await database.listPdsSpaceRecordOps({ spaceId: space.id })).ops
      ).toEqual([])
      // The record itself stays.
      expect(
        await database.getPdsSpaceRecord({
          spaceId: space.id,
          collection: 'com.example.note',
          rkey: 'old'
        })
      ).not.toBeNull()
    })

    it('deletes a space to a tombstone with its orphaned blobs, and revives it empty', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      await createBlob(did, 'bafy-space-only')
      await createBlob(did, 'bafy-shared')
      await database.commitPdsRepoWrite({
        did,
        rootCid: 'bafy-root',
        rev: '3kaaaaaaaaaa2',
        expectedRev: null,
        blocks: [],
        recordWrites: [
          {
            action: 'create',
            collection: 'app.bsky.feed.post',
            rkey: 'public',
            cid: 'bafy-public',
            blobCids: ['bafy-shared']
          }
        ]
      })
      await writeRecord(did, space.id, {
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        rkey: 'private',
        cid: 'bafy-private',
        blobCids: ['bafy-space-only', 'bafy-shared']
      })

      const result = await database.deletePdsSpace({ did, uri: space.uri })
      expect(result).toEqual({
        deleted: true,
        blobStorageKeys: [`pds-blobs/${did}/bafy-space-only`],
        notices: null
      })
      expect(
        await database.getPdsBlob({ did, cid: 'bafy-shared' })
      ).not.toBeNull()
      expect(
        await database.getPdsBlob({
          did,
          cid: 'bafy-space-only',
          includeUnreferenced: true
        })
      ).toBeNull()
      const tombstone = await database.getPdsSpace({ did, uri: space.uri })
      expect(tombstone).toMatchObject({
        policy: null,
        setHash: null,
        rev: null
      })
      expect(tombstone?.deletedAt).not.toBeNull()
      expect((await database.listPdsSpaces({ did })).spaces).toEqual([])
      expect(
        await database.configurePdsSpace({
          did,
          spaceId: space.id,
          policy: '{}',
          nextSpaceRev: () => 'unused'
        })
      ).toEqual({ configured: false })
      expect(await database.deletePdsSpace({ did, uri: space.uri })).toEqual({
        deleted: false,
        blobStorageKeys: [],
        notices: null
      })
      // Writes to a deleted space are refused.
      expect(
        (
          await writeRecord(did, space.id, {
            expectedRev: null,
            rev: '3kaaaaaaaaaa3',
            rkey: 'late',
            cid: 'bafy-late'
          })
        ).committed
      ).toBe(false)

      const revived = await createSpace(did)
      expect(revived.id).toBe(space.id)
      expect(revived.deletedAt).toBeNull()
      expect(
        (await database.listPdsSpaceRecords({ spaceId: space.id })).records
      ).toEqual([])
    })
  })

  describe('space sharing rows', () => {
    it('drops members and writers with the space and owes each syncer a deletion notice', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      const other = await createSpace(did, 'com.example.space', 'other')
      await seedSharing(space.id)
      await seedSharing(other.id)

      const deletedAt = new Date('2026-12-22T12:00:00Z')
      await database.deletePdsSpace({ did, uri: space.uri, deletedAt })

      expect(await countSpaceRows(did, [space.id])).toMatchObject({
        pds_space_members: 0,
        pds_space_writers: 0,
        pds_space_notify_registrations: 1
      })
      const registration = (spaceId: number) =>
        db
          .selectFrom('pds_space_notify_registrations')
          .selectAll()
          .where('spaceId', '=', spaceId)
          .executeTakeFirstOrThrow()
      const notice = await registration(space.id)
      expect(notice).toMatchObject({
        endpoint: 'https://sync.example',
        token: 'token',
        pendingNotice: 'spaceDeleted',
        noticeAttempts: 0
      })
      expect(Number(notice.noticeUntil)).toBe(
        deletedAt.getTime() + 72 * 60 * 60 * 1000
      )

      // The account's other space keeps its own.
      expect(await countSpaceRows(did, [other.id])).toMatchObject({
        pds_space_members: 1,
        pds_space_writers: 1
      })
      expect(await registration(other.id)).toMatchObject({
        pendingNotice: 'registrationExpired',
        noticeAttempts: 3
      })
    })

    it('forgets the syncers of a deleted space when it is created again', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      const other = await createSpace(did, 'com.example.space', 'other')
      await seedSharing(space.id)
      await seedSharing(other.id)
      await database.deletePdsSpace({ did, uri: space.uri })

      expect((await createSpace(did)).id).toBe(space.id)
      expect(await countSpaceRows(did, [space.id])).toMatchObject({
        pds_space_members: 0,
        pds_space_writers: 0,
        pds_space_notify_registrations: 0
      })
      expect(await countSpaceRows(did, [other.id])).toMatchObject({
        pds_space_notify_registrations: 1
      })
    })

    it('creates a deleted space again once for calls made at once', async () => {
      const did = await createRepo()
      const uri = `at:space/${did}/com.example.space/again`
      const create = () =>
        database.createPdsSpace({
          did,
          uri,
          authorityDid: did,
          spaceType: 'com.example.space',
          skey: 'again'
        })
      await create()
      for (let i = 0; i < 5; i++) {
        await database.deletePdsSpace({ did, uri })
        const results = await Promise.all([create(), create(), create()])
        expect(results.filter(({ created }) => created)).toHaveLength(1)
      }
    })

    it('keeps members, writers and registrations when the records are cleared', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      await seedSharing(space.id)
      expect(
        await database.commitPdsSpaceWrite({
          did,
          space: { id: space.id },
          expectedRev: null,
          rev: '3kaaaaaaaaaa2',
          setHash: SET_HASH,
          ops: [],
          clear: { keep: [] }
        })
      ).toMatchObject({ committed: true })
      expect(await countSpaceRows(did, [space.id])).toMatchObject({
        pds_space_members: 1,
        pds_space_writers: 1,
        pds_space_notify_registrations: 1
      })
    })
  })

  describe('writers and spaceRev', () => {
    const DATA = new Uint8Array(32).fill(3)
    // Counts up from the current one, so two callers that read the same
    // current rev would both store the same next one.
    const nextSpaceRev = (current: string | null) =>
      String(Number(current ?? '0') + 1).padStart(4, '0')

    const commit = (
      did: string,
      spaceId: number,
      expectedRev: string | null,
      rev: string,
      data = DATA
    ) =>
      database.commitPdsSpaceWrite({
        did,
        space: { id: spaceId },
        expectedRev,
        rev,
        setHash: SET_HASH,
        ops: [],
        writer: {
          data,
          nextSpaceRev,
          mayWrite: () => true,
          maxWriters: 100
        }
      })

    // A writer from another server, as its notice will record it.
    const addWriter = (spaceId: number, writerDid: string, spaceRev: string) =>
      db
        .insertInto('pds_space_writers')
        .values({
          spaceId,
          writerDid,
          repoRev: '3kaaaaaaaaaa2',
          data: Buffer.from(DATA),
          spaceRev
        })
        .execute()

    it('records the authority with its commit, in the same transaction', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      expect(await database.getPdsSpaceRev({ spaceId: space.id })).toBeNull()
      expect((await database.listPdsSpaces({ did })).spaces).toMatchObject([
        { spaceRev: null }
      ])

      const update = { spaceId: space.id, spaceRev: '0001', prevSpaceRev: null }
      expect(await commit(did, space.id, null, '3kaaaaaaaaaa2')).toMatchObject({
        update
      })
      expect(
        await database.getPdsSpaceWriterAt({
          spaceId: space.id,
          spaceRev: '0001'
        })
      ).toMatchObject({ writerDid: did, repoRev: '3kaaaaaaaaaa2' })
      const second = new Uint8Array(32).fill(4)
      expect(
        await commit(did, space.id, '3kaaaaaaaaaa2', '3kaaaaaaaaaa3', second)
      ).toMatchObject({
        update: { spaceId: space.id, spaceRev: '0002', prevSpaceRev: '0001' }
      })
      // The newer commit took the writer's row with it.
      expect(
        await database.getPdsSpaceWriterAt({
          spaceId: space.id,
          spaceRev: '0001'
        })
      ).toBeNull()
      expect(await database.listPdsSpaceWriters({ spaceId: space.id })).toEqual(
        [
          {
            writerDid: did,
            repoRev: '3kaaaaaaaaaa3',
            data: Buffer.from(second),
            spaceRev: '0002',
            removedAt: null
          }
        ]
      )
      expect(await database.getPdsSpaceRev({ spaceId: space.id })).toBe('0002')
      expect((await database.listPdsSpaces({ did })).spaces).toMatchObject([
        { spaceRev: '0002' }
      ])

      // A commit that is refused records nothing, and one whose writer row
      // cannot be stored is not kept.
      expect(
        (await commit(did, space.id, '3kaaaaaaaaaa2', '3kaaaaaaaaaa4'))
          .committed
      ).toBe(false)
      await expect(
        database.commitPdsSpaceWrite({
          did,
          space: { id: space.id },
          expectedRev: '3kaaaaaaaaaa3',
          rev: '3kaaaaaaaaaa4',
          setHash: SET_HASH,
          ops: [],
          writer: {
            data: DATA,
            nextSpaceRev: () => {
              throw new Error('no rev')
            },
            mayWrite: () => true,
            maxWriters: 100
          }
        })
      ).rejects.toThrow('no rev')
      expect((await database.getPdsSpace({ did, uri: space.uri }))?.rev).toBe(
        '3kaaaaaaaaaa3'
      )
      expect(await database.getPdsSpaceRev({ spaceId: space.id })).toBe('0002')
    })

    it('removes a writer once, at a new spaceRev, until it writes again', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      await commit(did, space.id, null, '3kaaaaaaaaaa2')
      await addWriter(space.id, 'did:plc:friend', '0002')
      const remove = (writerDid: string, spaceId = space.id) =>
        database.removePdsSpaceWriter({ spaceId, writerDid, nextSpaceRev })

      expect(await remove(did)).toEqual({
        spaceId: space.id,
        spaceRev: '0003',
        prevSpaceRev: '0002'
      })
      expect(await remove(did)).toBeNull()
      expect(await remove('did:plc:never')).toBeNull()
      const writers = await database.listPdsSpaceWriters({ spaceId: space.id })
      expect(writers).toMatchObject([
        { writerDid: 'did:plc:friend', spaceRev: '0002', removedAt: null },
        { writerDid: did, spaceRev: '0003', removedAt: expect.any(Number) }
      ])

      await commit(did, space.id, '3kaaaaaaaaaa2', '3kaaaaaaaaaa3')
      expect(
        (await database.listPdsSpaceWriters({ spaceId: space.id }))[1]
      ).toMatchObject({ writerDid: did, spaceRev: '0004', removedAt: null })

      await database.deletePdsSpace({ did, uri: space.uri })
      expect(await remove('did:plc:friend')).toBeNull()
    })

    it('pages writers in spaceRev order from a cursor', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      for (const [name, spaceRev] of [
        ['c', '0003'],
        ['a', '0001'],
        ['b', '0002']
      ]) {
        await addWriter(space.id, `did:plc:${name}`, spaceRev)
      }
      const page = async (cursor?: string, limit?: number) =>
        (
          await database.listPdsSpaceWriters({
            spaceId: space.id,
            cursor,
            limit
          })
        ).map((writer) => writer.writerDid)
      expect(await page()).toEqual(['did:plc:a', 'did:plc:b', 'did:plc:c'])
      expect(await page(undefined, 2)).toEqual(['did:plc:a', 'did:plc:b'])
      expect(await page('0002')).toEqual(['did:plc:c'])
      expect(await page('0003')).toEqual([])
    })

    it('never gives two changes made at once the same spaceRev', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      const friends = Array.from({ length: 6 }, (_, i) => `did:plc:f${i}`)
      for (const [i, friend] of friends.entries()) {
        await addWriter(space.id, friend, nextSpaceRev(String(i)))
      }
      await Promise.all([
        commit(did, space.id, null, '3kaaaaaaaaaa2'),
        ...friends.map((writerDid) =>
          database.removePdsSpaceWriter({
            spaceId: space.id,
            writerDid,
            nextSpaceRev
          })
        )
      ])
      const revs = (
        await database.listPdsSpaceWriters({ spaceId: space.id })
      ).map((writer) => writer.spaceRev)
      expect(revs).toEqual(
        Array.from({ length: 7 }, (_, i) => nextSpaceRev(String(i + 6)))
      )
    })
  })

  describe('spaces of other authorities', () => {
    const DATA = new Uint8Array(32).fill(5)
    const TYPE = 'com.example.space'
    const nextSpaceRev = (current: string | null) =>
      String(Number(current ?? '0') + 1).padStart(4, '0')

    // `did`'s first commit into `authority`'s space.
    const writeCopy = (
      did: string,
      authority: string,
      {
        skey = 'self',
        ops = [],
        mayWrite
      }: {
        skey?: string
        ops?: CommitPdsSpaceWriteParams['ops']
        mayWrite?: (policy: string | null) => boolean | 'unanswered'
      } = {}
    ) =>
      database.commitPdsSpaceWrite({
        did,
        space: {
          uri: spaceUri(authority, TYPE, skey),
          authorityDid: authority,
          spaceType: TYPE,
          skey
        },
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        setHash: SET_HASH,
        ops,
        ...(mayWrite
          ? { writer: { data: DATA, nextSpaceRev, mayWrite, maxWriters: 100 } }
          : {})
      })
    const listUris = async (did: string) =>
      (await database.listPdsSpaces({ did })).spaces.map(({ uri }) => uri)

    it('creates the copy with the first commit, and no row when that fails', async () => {
      const did = await createRepo()
      const authority = 'did:plc:elsewhere'
      const uri = spaceUri(authority, TYPE, 'self')
      const op = (cid: string) => ({
        collection: 'com.example.note',
        rkey: 'one',
        cid,
        prev: null,
        value: Buffer.from(cid)
      })
      // The row is written first; a record with no rev then fails.
      await expect(
        database.commitPdsSpaceWrite({
          did,
          space: {
            uri,
            authorityDid: authority,
            spaceType: TYPE,
            skey: 'self'
          },
          expectedRev: null,
          rev: null as unknown as string,
          setHash: SET_HASH,
          ops: [op('bafy-a')]
        })
      ).rejects.toThrow()
      expect(await database.getPdsSpace({ did, uri })).toBeNull()

      const result = await writeCopy(did, authority, { ops: [op('bafy-a')] })
      const space = await database.getPdsSpace({ did, uri })
      expect(result).toMatchObject({ committed: true, spaceId: space!.id })
      expect(space).toMatchObject({
        authorityDid: authority,
        policy: null,
        rev: '3kaaaaaaaaaa2'
      })
      expect(await database.getPdsSpaceById({ spaceId: space!.id })).toEqual(
        space
      )
      expect(
        (await database.listPdsSpaceRecords({ spaceId: space!.id })).records
      ).toHaveLength(1)
      expect((await database.listPdsSpaces({ did })).spaces).toMatchObject([
        { uri, spaceRev: null }
      ])
    })

    it('stops at each cap, counting the account’s copies that hold a record alone', async () => {
      const did = await createRepo()
      const neighbour = await createRepo()
      const [a, b, c] = ['did:plc:else-a', 'did:plc:else-b', 'did:plc:else-c']
      const committed = { committed: true }
      const refused = { committed: false, reason: 'tooManySpaces' }
      let revs = 0
      // One op in the account's copy, which is created or found by its row.
      const write = async (
        authority: string,
        skey: string,
        cid: string | null = 'bafy-a',
        writer = did
      ) => {
        const uri = spaceUri(authority, TYPE, skey)
        const held = await database.getPdsSpace({ did: writer, uri })
        return database.commitPdsSpaceWrite({
          did: writer,
          space: held
            ? { id: held.id }
            : { uri, authorityDid: authority, spaceType: TYPE, skey },
          copyCap: {
            authorityDid: authority,
            maxSpaces: 3,
            maxSpacesPerAuthority: 2
          },
          expectedRev: held?.rev ?? null,
          rev: `3kaaaaaaaa${String(++revs).padStart(3, '2')}`,
          setHash: SET_HASH,
          ops: [
            {
              collection: 'com.example.note',
              rkey: 'one',
              cid,
              prev: null,
              ...(cid ? { value: Buffer.from(cid) } : {})
            }
          ]
        })
      }
      // Neither its own space nor another account's copies count.
      const own = await createSpace(did)
      await database.commitPdsSpaceWrite({
        did,
        space: { id: own.id },
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        setHash: SET_HASH,
        ops: [
          {
            collection: 'com.example.note',
            rkey: 'one',
            cid: 'bafy-own',
            prev: null,
            value: Buffer.from('own')
          }
        ]
      })
      for (const skey of ['x', 'y']) await write(a, skey, 'bafy-n', neighbour)

      expect(await write(a, 'one')).toMatchObject(committed)
      expect(await write(a, 'two')).toMatchObject(committed)
      expect(await write(a, 'three')).toEqual(refused)
      expect(await write(b, 'one')).toMatchObject(committed)
      expect(await write(c, 'one')).toEqual(refused)
      // A refusal leaves no row, and a copy that holds a record takes more.
      expect(await listUris(did)).toHaveLength(4)
      expect(await write(a, 'one', 'bafy-b')).toMatchObject(committed)

      // Its last record gone, the copy gives its place up and must ask again.
      expect(await write(a, 'two', null)).toMatchObject(committed)
      expect(await write(c, 'one')).toMatchObject(committed)
      expect(await write(a, 'two')).toEqual(refused)
      expect(await write(c, 'one', null)).toMatchObject(committed)
      expect(await write(a, 'two')).toMatchObject(committed)
    })

    it('takes writes of two accounts into each other’s spaces at once', async () => {
      const dids = [await createRepo(), await createRepo()]
      const spaces = [await createSpace(dids[0]), await createSpace(dids[1])]
      const revs = Array.from(
        { length: 15 },
        (_, round) => `3kaaaaaaaaa${String(round + 10)}`
      )
      for (const [round, rev] of revs.entries()) {
        const results = await Promise.all(
          dids.map(async (did, index) => {
            const { uri, id } = spaces[1 - index]
            const copy = await database.getPdsSpace({ did, uri })
            expect(copy?.id).not.toBe(id)
            return database.commitPdsSpaceWrite({
              did,
              space: copy
                ? { id: copy.id }
                : {
                    uri,
                    authorityDid: dids[1 - index],
                    spaceType: TYPE,
                    skey: 'self'
                  },
              expectedRev: revs[round - 1] ?? null,
              rev,
              setHash: SET_HASH,
              ops: [],
              writer: {
                data: DATA,
                nextSpaceRev,
                mayWrite: () => true,
                maxWriters: 100
              }
            })
          })
        )
        expect(results).toMatchObject([
          { committed: true },
          { committed: true }
        ])
      }
      for (const [index, { id }] of spaces.entries()) {
        expect(
          await database.listPdsSpaceWriters({ spaceId: id })
        ).toMatchObject([{ writerDid: dids[1 - index], repoRev: revs.at(-1) }])
      }
    })

    it('records the write in the authority’s own space only if its policy allows the writer', async () => {
      const authority = await createRepo()
      const did = await createRepo()
      const space = await createSpace(authority)
      const policies: unknown[] = []
      await writeCopy(did, authority, {
        mayWrite: (policy) => {
          policies.push(policy)
          return false
        }
      })
      expect(policies).toEqual([space.policy])
      expect(await database.listPdsSpaceWriters({ spaceId: space.id })).toEqual(
        []
      )
      // Refused or not, the account's own commit stands.
      expect(await listUris(did)).toEqual([space.uri])

      // One the policy leaves to an app is not counted yet, and that is said.
      const waiting = await createRepo()
      expect(
        await writeCopy(waiting, authority, { mayWrite: () => 'unanswered' })
      ).toMatchObject({
        committed: true,
        update: null,
        isWriterUnanswered: true
      })
      expect(await database.listPdsSpaceWriters({ spaceId: space.id })).toEqual(
        []
      )

      const other = await createRepo()
      await writeCopy(other, authority, { mayWrite: () => true })
      expect(
        await database.listPdsSpaceWriters({ spaceId: space.id })
      ).toMatchObject([
        { writerDid: other, repoRev: '3kaaaaaaaaaa2', spaceRev: '0001' }
      ])
      const copy = await database.getPdsSpace({ did: other, uri: space.uri })
      expect(await database.listPdsSpaceWriters({ spaceId: copy!.id })).toEqual(
        []
      )
    })

    it('keeps the commit when the authority’s space is missing or deleted', async () => {
      const authority = await createRepo()
      const did = await createRepo()
      expect(
        await writeCopy(did, authority, { mayWrite: () => true })
      ).toMatchObject({ committed: true })
      const space = await createSpace(authority, TYPE, 'gone')
      await database.deletePdsSpace({ did: authority, uri: space.uri })
      expect(
        await writeCopy(did, authority, { skey: 'gone', mayWrite: () => true })
      ).toMatchObject({ committed: true })
      expect(await database.listPdsSpaceWriters({ spaceId: space.id })).toEqual(
        []
      )
    })

    it('records a noticed write once per rev, refusing by policy and existence', async () => {
      const authority = await createRepo()
      const space = await createSpace(authority)
      const record = (
        repoRev: string,
        {
          uri = space.uri,
          mayWrite = true,
          writerDid = 'did:plc:friend'
        }: {
          uri?: string
          mayWrite?: boolean | 'unanswered'
          writerDid?: string
        } = {}
      ) =>
        database.recordPdsSpaceWriter({
          authorityDid: authority,
          uri,
          writerDid,
          repoRev,
          data: DATA,
          nextSpaceRev,
          maxWriters: 100,
          mayWrite: () => mayWrite
        })
      expect(await record('3kaaaaaaaaaa2', { mayWrite: false })).toEqual({
        status: 'forbidden'
      })
      expect(await record('3kaaaaaaaaaa2', { mayWrite: 'unanswered' })).toEqual(
        { status: 'unanswered' }
      )
      expect(await record('3kaaaaaaaaaa2', { uri: `${space.uri}x` })).toEqual({
        status: 'notFound'
      })
      expect(await database.getPdsSpaceRev({ spaceId: space.id })).toBeNull()

      expect(await record('3kaaaaaaaaaa4')).toEqual({
        status: 'recorded',
        update: { spaceId: space.id, spaceRev: '0001', prevSpaceRev: null }
      })
      // An older commit, and the same one again, change nothing.
      for (const repoRev of ['3kaaaaaaaaaa3', '3kaaaaaaaaaa4']) {
        expect(await record(repoRev)).toEqual({
          status: 'recorded',
          update: null
        })
      }
      expect(
        await database.listPdsSpaceWriters({ spaceId: space.id })
      ).toMatchObject([{ repoRev: '3kaaaaaaaaaa4', spaceRev: '0001' }])

      // Another account's copy of the space is not the space.
      const did = await createRepo()
      await writeCopy(did, 'did:plc:elsewhere', { skey: 'theirs' })
      expect(
        await database.recordPdsSpaceWriter({
          authorityDid: 'did:plc:elsewhere',
          uri: spaceUri('did:plc:elsewhere', TYPE, 'theirs'),
          writerDid: did,
          repoRev: '3kaaaaaaaaaa2',
          data: DATA,
          nextSpaceRev,
          maxWriters: 100,
          mayWrite: () => true
        })
      ).toEqual({ status: 'notFound' })
    })

    it('gives writers noticed at once their own spaceRev, and none to a space deleted meanwhile', async () => {
      const authority = await createRepo()
      const space = await createSpace(authority)
      const record = (writerDid: string, uri = space.uri) =>
        database.recordPdsSpaceWriter({
          authorityDid: authority,
          uri,
          writerDid,
          repoRev: '3kaaaaaaaaaa2',
          data: DATA,
          nextSpaceRev,
          maxWriters: 100,
          mayWrite: () => true
        })
      await Promise.all(
        ['a', 'b', 'c', 'd', 'e'].map((name) => record(`did:plc:${name}`))
      )
      const writers = await database.listPdsSpaceWriters({ spaceId: space.id })
      expect(writers.map(({ spaceRev }) => spaceRev)).toEqual([
        '0001',
        '0002',
        '0003',
        '0004',
        '0005'
      ])

      for (let round = 0; round < 5; round++) {
        const raced = await createSpace(authority, TYPE, `raced${round}`)
        await Promise.all([
          record('did:plc:late', raced.uri),
          database.deletePdsSpace({ did: authority, uri: raced.uri })
        ])
        expect(
          await database.listPdsSpaceWriters({ spaceId: raced.id })
        ).toEqual([])
      }
    })
  })

  describe('notification registrations', () => {
    const NOTIFY = { endpoint: 'https://sync.example', token: 'token-a' }
    const EXPIRES_AT = Date.now() + 600_000

    const registrations = (spaceId: number) =>
      db
        .selectFrom('pds_space_notify_registrations')
        .selectAll()
        .where('spaceId', '=', spaceId)
        .orderBy('id', 'asc')
        .execute()

    it('stores an endpoint and token once per space, and renews it with no notice owed', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      const other = await createSpace(did, 'com.example.space', 'other')
      const known = (spaceId = space.id, notify = NOTIFY) =>
        database.hasPdsSpaceNotifyRegistration({ spaceId, ...notify })
      expect(await known()).toBe(false)
      expect(
        await database.putPdsSpaceNotifyRegistration({
          spaceId: space.id,
          ...NOTIFY,
          expiresAt: EXPIRES_AT - 60_000,
          maxRegistrations: 200
        })
      ).toBe('registered')
      expect(await known()).toBe(true)
      expect(await known(other.id)).toBe(false)
      expect(await known(space.id, { ...NOTIFY, token: 'token-b' })).toBe(false)

      // Lapsed, with its expiry notice sent and one more owed.
      await db
        .updateTable('pds_space_notify_registrations')
        .set({
          expiryNotified: true,
          pendingNotice: 'registrationExpired',
          noticeAttempts: 4,
          noticeUntil: new Date(EXPIRES_AT)
        })
        .where('spaceId', '=', space.id)
        .execute()
      await database.putPdsSpaceNotifyRegistration({
        spaceId: space.id,
        ...NOTIFY,
        expiresAt: EXPIRES_AT,
        maxRegistrations: 200
      })
      const [row, ...rest] = await registrations(space.id)
      expect(rest).toEqual([])
      expect({
        ...row,
        expiresAt: Number(row.expiresAt),
        expiryNotified: Boolean(row.expiryNotified)
      }).toMatchObject({
        ...NOTIFY,
        registrationKey: expect.stringMatching(/^[\w-]{43}$/),
        expiresAt: EXPIRES_AT,
        expiryNotified: false,
        pendingNotice: null,
        noticeAttempts: 0,
        noticeUntil: null
      })

      await database.putPdsSpaceNotifyRegistration({
        spaceId: space.id,
        ...NOTIFY,
        expiresAt: Date.now() - 1_000,
        maxRegistrations: 200
      })
      expect(await known()).toBe(false)
    })

    it('stores nothing for a space that is gone, however the two are timed', async () => {
      const did = await createRepo()
      const put = (spaceId: number, token: string) =>
        database.putPdsSpaceNotifyRegistration({
          spaceId,
          endpoint: NOTIFY.endpoint,
          token,
          expiresAt: EXPIRES_AT,
          maxRegistrations: 200
        })
      expect(await put(999_999_999, 'nowhere')).toBe('notFound')
      for (let i = 0; i < 5; i++) {
        const space = await createSpace(did, 'com.example.space', `gone${i}`)
        const stored = await Promise.all([
          put(space.id, 'a'),
          put(space.id, 'b'),
          database.deletePdsSpace({ did, uri: space.uri }),
          put(space.id, 'c')
        ])
        // Whatever was stored got in before the deletion, which marked it.
        const rows = await registrations(space.id)
        expect(rows).toHaveLength(
          [stored[0], stored[1], stored[3]].filter(
            (result) => result === 'registered'
          ).length
        )
        for (const row of rows) {
          expect(row.pendingNotice).toBe('spaceDeleted')
        }
        expect(stored[2].notices).toEqual(
          rows.length > 0
            ? { spaceId: space.id, noticeUntil: Number(rows[0].noticeUntil) }
            : null
        )
        expect(await put(space.id, 'late')).toBe('notFound')
      }

      // The same when the whole account goes: no row outlives its space, however
      // far the deletion is when one is stored.
      for (let i = 0; i < 4; i++) {
        const owner = await createRepo()
        const space = await createSpace(owner)
        let deleted = false
        const keepPutting = async (name: string) => {
          for (let n = 0; !deleted; n++) await put(space.id, `${name}${n}`)
        }
        await Promise.all([
          database.deletePdsRepoContent({ did: owner }).then(() => {
            deleted = true
          }),
          ...['a', 'b', 'c'].map(keepPutting)
        ])
        expect(await registrations(space.id)).toEqual([])
      }
    })

    it('holds so many live ones per space, however many ask at once', async () => {
      const space = await createSpace(await createRepo())
      const put = (token: string, expiresAt = EXPIRES_AT) =>
        database.putPdsSpaceNotifyRegistration({
          spaceId: space.id,
          endpoint: NOTIFY.endpoint,
          token,
          expiresAt,
          maxRegistrations: 3
        })
      const count = () =>
        database.countPdsSpaceNotifyRegistrations({ spaceId: space.id })
      // Lapsed ones take no place.
      for (const token of ['old', 'older']) {
        expect(await put(token, Date.now() - 1_000)).toBe('registered')
      }
      expect(await count()).toBe(0)
      const results = await Promise.all(
        ['a', 'b', 'c', 'd', 'e', 'f'].map((token) => put(token))
      )
      expect(results.toSorted()).toEqual([
        ...Array(3).fill('full'),
        ...Array(3).fill('registered')
      ])
      expect(await count()).toBe(3)
      // One that has a place keeps it, and one that lapsed needs a new one.
      const live = ['a', 'b', 'c', 'd', 'e', 'f'][results.indexOf('registered')]
      expect(await put(live)).toBe('registered')
      expect(await put('old')).toBe('full')
      expect(await count()).toBe(3)
    })

    it('are claimed once when they lapse, and settled only for the notice that was sent', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      const spaceId = space.id
      const now = Date.now()
      const put = (token: string, expiresAt: number) =>
        database.putPdsSpaceNotifyRegistration({
          spaceId,
          endpoint: NOTIFY.endpoint,
          token,
          expiresAt,
          maxRegistrations: 200
        })
      const audience = () => database.hasPdsSpaceUpdateAudience({ spaceId })
      expect(await audience()).toBe(false)
      for (const token of ['a', 'b', 'c', 'd']) await put(token, now)
      expect(await audience()).toBe(true)
      const notices = { spaceId, noticeUntil: now + 60_000 }
      const claims = await Promise.all(
        [1, 2, 3].map(() =>
          database.claimLapsedPdsSpaceNotifyRegistrations({ ...notices, now })
        )
      )
      expect(claims.toSorted()).toEqual([0, 0, 4])
      // All were told, or will be, that they lapsed: an update has nobody.
      expect(await audience()).toBe(false)
      await put('live', now + 60_000)
      expect(
        await database.listPdsSpaceNotifyRegistrations({
          spaceId,
          now,
          limit: 200
        })
      ).toEqual([
        { id: expect.any(Number), endpoint: NOTIFY.endpoint, token: 'live' }
      ])

      const owed = async (attempt: number, noticeUntil = notices.noticeUntil) =>
        (
          await database.listPdsSpaceNotices({
            spaceId,
            noticeUntil,
            attempt,
            limit: 200
          })
        ).map(({ token }) => token)
      expect(await owed(0)).toEqual(['a', 'b', 'c', 'd'])
      expect(await owed(0, notices.noticeUntil + 1)).toEqual([])
      const idOf = Object.fromEntries(
        (await registrations(spaceId)).map(({ id, token }) => [
          token,
          Number(id)
        ])
      )
      // Renewed after its call began, so what came of that says nothing.
      await put('d', now + 60_000)
      const settle = (attempt: number, change: Record<string, number[]>) =>
        database.settlePdsSpaceNotices({
          ...notices,
          attempt,
          delivered: [],
          dropped: [],
          failed: [],
          ...change
        })
      await settle(0, {
        delivered: [idOf.a],
        dropped: [idOf.b, idOf.d, idOf.live],
        failed: [idOf.c]
      })
      expect(
        (await registrations(spaceId)).map((row) => [
          row.token,
          row.pendingNotice,
          row.noticeAttempts
        ])
      ).toEqual([
        ['a', null, 0],
        ['c', 'registrationExpired', 1],
        ['d', null, 0],
        ['live', null, 0]
      ])
      expect(await owed(0)).toEqual([])
      expect(await owed(1)).toEqual(['c'])

      // The space goes: every one is owed that instead, by its own deadline.
      const { notices: deletion } = await database.deletePdsSpace({
        did,
        uri: space.uri
      })
      await settle(1, { dropped: [idOf.c], delivered: [idOf.a] })
      expect(await owed(5)).toEqual([])
      expect(await owed(0, deletion!.noticeUntil)).toEqual([
        'a',
        'c',
        'd',
        'live'
      ])
      expect(
        await database.claimLapsedPdsSpaceNotifyRegistrations({
          ...notices,
          now
        })
      ).toBe(0)
    })
  })

  describe('members and configuration', () => {
    const DATA = new Uint8Array(32).fill(3)
    const nextSpaceRev = (prev: string | null) =>
      String(Number(prev ?? 0) + 1).padStart(4, '0')
    const member = (memberDid: string, canRead = true, canWrite = false) => ({
      memberDid,
      canRead,
      canWrite
    })
    const setup = async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      const configure = (
        change: Partial<Parameters<typeof database.configurePdsSpace>[0]>
      ) =>
        database.configurePdsSpace({
          did,
          spaceId: space.id,
          nextSpaceRev,
          ...change
        })
      const record = (
        writerDid: string,
        repoRev: string,
        maxWriters = 100,
        mayWrite: Parameters<
          typeof database.recordPdsSpaceWriter
        >[0]['mayWrite'] = () => true
      ) =>
        database.recordPdsSpaceWriter({
          authorityDid: did,
          uri: space.uri,
          writerDid,
          repoRev,
          data: DATA,
          nextSpaceRev,
          maxWriters,
          mayWrite
        })
      return { did, space, configure, record }
    }

    it('adds, changes, pages, counts and removes members', async () => {
      const { space, configure } = await setup()
      const spaceId = space.id
      await configure({
        putMembers: [member('did:plc:b'), member('did:plc:a', false, true)]
      })
      await configure({ putMembers: [member('did:plc:b', true, true)] })
      expect(await database.listPdsSpaceMembers({ spaceId })).toEqual([
        member('did:plc:a', false, true),
        member('did:plc:b', true, true)
      ])
      expect(
        await database.listPdsSpaceMembers({
          spaceId,
          cursor: 'did:plc:a',
          limit: 1
        })
      ).toEqual([member('did:plc:b', true, true)])
      expect(await database.countPdsSpaceMembers({ spaceId })).toBe(2)
      await configure({ removeMembers: ['did:plc:a', 'did:plc:nobody'] })
      expect(
        await database.getPdsSpaceMember({ spaceId, memberDid: 'did:plc:a' })
      ).toBeNull()
      await configure({ clearMembers: true })
      expect(await database.countPdsSpaceMembers({ spaceId })).toBe(0)
    })

    it('takes those who lose write access out of the writers, once each', async () => {
      const { space, configure, record } = await setup()
      await configure({
        putMembers: ['did:plc:a', 'did:plc:b', 'did:plc:c'].map((did) =>
          member(did, true, true)
        )
      })
      // `d` writes under an open policy: it is no member.
      for (const did of ['did:plc:a', 'did:plc:b', 'did:plc:c', 'did:plc:d']) {
        await record(did, '3kaaaaaaaaaa2')
      }
      const change = {
        putMembers: [member('did:plc:a'), member('did:plc:c', false, true)],
        removeMembers: ['did:plc:b', 'did:plc:d']
      }
      expect(await configure(change)).toEqual({
        configured: true,
        updates: [
          { spaceId: space.id, spaceRev: '0005', prevSpaceRev: '0004' },
          { spaceId: space.id, spaceRev: '0006', prevSpaceRev: '0005' }
        ]
      })
      expect(await configure(change)).toEqual({ configured: true, updates: [] })
      expect(
        (await database.listPdsSpaceWriters({ spaceId: space.id })).map(
          ({ writerDid, removedAt }) => [writerDid, removedAt !== null]
        )
      ).toEqual([
        ['did:plc:c', false],
        ['did:plc:d', false],
        ['did:plc:a', true],
        ['did:plc:b', true]
      ])
    })

    it('changes nothing when its commit cannot be made', async () => {
      const { space, configure } = await setup()
      const commit = {
        expectedRev: '3kaaaaaaaaaaz',
        rev: '3kbaaaaaaaaaa',
        setHash: SET_HASH,
        ops: []
      }
      await expect(
        configure({
          policy: '{"$type":"y"}',
          putMembers: [member('did:plc:a')],
          commit
        })
      ).rejects.toThrow('Space repo changed')
      expect(
        (await database.getPdsSpaceById({ spaceId: space.id }))?.policy
      ).toBe(space.policy)
      expect(await database.countPdsSpaceMembers({ spaceId: space.id })).toBe(0)
    })

    it('asks the policy about a writer with its member entry, as both are then', async () => {
      const { space, configure, record } = await setup()
      await configure({ putMembers: [member('did:plc:a', false, true)] })
      const asked: unknown[] = []
      const mayWrite = (...args: unknown[]) => asked.push(args) > 0
      await record('did:plc:a', '3kaaaaaaaaaa2', 100, mayWrite)
      await record('did:plc:x', '3kaaaaaaaaaa2', 100, mayWrite)
      expect(asked).toEqual([
        [space.policy, member('did:plc:a', false, true)],
        [space.policy, null]
      ])
      // Whichever of a removal and a write comes first, a removed member is
      // not left as a writer.
      for (let i = 0; i < 5; i++) {
        await configure({ putMembers: [member('did:plc:a', false, true)] })
        await Promise.all([
          record(
            'did:plc:a',
            `3kaaaaaaaaab${i + 2}`,
            100,
            (_policy, entry) => entry?.canWrite === true
          ),
          configure({ removeMembers: ['did:plc:a'] })
        ])
        const writers = await database.listPdsSpaceWriters({
          spaceId: space.id
        })
        expect(
          writers.find(({ writerDid }) => writerDid === 'did:plc:a')?.removedAt
        ).not.toBeNull()
      }
    })

    it('takes no more unlisted writers than there is room for', async () => {
      const { did, configure, record } = await setup()
      await configure({ putMembers: [member('did:plc:a', false, true)] })
      const status = async (writer: string, rev = '3kaaaaaaaaaa2') =>
        (await record(writer, rev, 2)).status
      expect(await status('did:plc:x')).toBe('recorded')
      expect(await status('did:plc:y')).toBe('recorded')
      expect(await status('did:plc:z')).toBe('full')
      // One that is there goes on, and so do a member and the authority.
      expect(await status('did:plc:x', '3kaaaaaaaaaa3')).toBe('recorded')
      expect(await status('did:plc:a')).toBe('recorded')
      expect(await status(did)).toBe('recorded')
    })

    it('counts a removed writer that writes again as a new one', async () => {
      const { space, record } = await setup()
      const status = async (writer: string, rev = '3kaaaaaaaaaa2') =>
        (await record(writer, rev, 2)).status
      expect(await status('did:plc:x')).toBe('recorded')
      await database.removePdsSpaceWriter({
        spaceId: space.id,
        writerDid: 'did:plc:x',
        nextSpaceRev
      })
      expect(await status('did:plc:y')).toBe('recorded')
      expect(await status('did:plc:z')).toBe('recorded')
      expect(await status('did:plc:x', '3kaaaaaaaaaa3')).toBe('full')
      const writers = await database.listPdsSpaceWriters({ spaceId: space.id })
      expect(
        writers.filter(({ removedAt }) => removedAt === null)
      ).toHaveLength(2)
    })

    it('keeps the named collections of a cleared repo', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      const revs = [null, '3kaaaaaaaaaa2', '3kaaaaaaaaaa3']
      for (const [i, collection] of [
        'com.example.note',
        'com.example.kept'
      ].entries()) {
        await writeRecord(did, space.id, {
          expectedRev: revs[i],
          rev: revs[i + 1]!,
          collection,
          rkey: 'r',
          cid: `bafyrec${i}`
        })
      }
      await database.commitPdsSpaceWrite({
        did,
        space: { id: space.id },
        expectedRev: '3kaaaaaaaaaa3',
        rev: '3kaaaaaaaaaa4',
        setHash: SET_HASH,
        ops: [],
        clear: { keep: ['com.example.kept'] }
      })
      expect(
        (await database.listPdsSpaceRecords({ spaceId: space.id })).records
      ).toMatchObject([{ collection: 'com.example.kept' }])
    })

    it('registers only a reader the policy lets in, and so many at one address', async () => {
      const { did, space, configure } = await setup()
      await configure({ putMembers: [member('did:plc:a')] })
      const put = (
        token: string,
        did?: string,
        endpoint = 'https://sync.example'
      ) =>
        database.putPdsSpaceNotifyRegistration({
          spaceId: space.id,
          endpoint,
          token,
          expiresAt: Date.now() + 60_000,
          maxRegistrations: 10,
          maxRegistrationsPerEndpoint: 2,
          reader: { did, mayRead: (_policy, entry) => entry?.canRead === true }
        })
      expect(await put('a', 'did:plc:b')).toBe('forbidden')
      expect(await put('a')).toBe('forbidden')
      expect(
        (
          await Promise.all(
            ['a', 'b', 'c', 'd'].map((token) => put(token, 'did:plc:a'))
          )
        ).toSorted()
      ).toEqual(['full', 'full', 'registered', 'registered'])
      const other = 'https://other.example'
      expect(await put('a', 'did:plc:a', other)).toBe('registered')
      const known = () =>
        database.hasPdsSpaceNotifyRegistration({
          spaceId: space.id,
          endpoint: other,
          token: 'a'
        })
      const withdraw = (token: string) =>
        database.deletePdsSpaceNotifyRegistration({
          spaceId: space.id,
          endpoint: other,
          token
        })
      await withdraw('b')
      expect(await known()).toBe(true)
      await withdraw('a')
      expect(await known()).toBe(false)

      // One still owed a notice stays, to hear it.
      await put('owed', 'did:plc:a', other)
      await database.deletePdsSpace({ did, uri: space.uri })
      await withdraw('owed')
      expect(
        await db
          .selectFrom('pds_space_notify_registrations')
          .select(['token', 'pendingNotice'])
          .where('spaceId', '=', space.id)
          .where('endpoint', '=', other)
          .execute()
      ).toEqual([{ token: 'owed', pendingNotice: 'spaceDeleted' }])
    })
  })

  describe('blob privacy', () => {
    it('never serves, lists, prunes or stages a blob only a space record names', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      const other = await createSpace(did, 'com.example.other')
      await createBlob(did, 'bafy-private-blob', 100)
      await createBlob(did, 'bafy-staged-blob', 5)
      await writeRecord(did, space.id, {
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        rkey: 'with-blob',
        cid: 'bafy-record',
        blobCids: ['bafy-private-blob']
      })

      // Public reads: not found, not listed.
      expect(
        await database.getPdsBlob({ did, cid: 'bafy-private-blob' })
      ).toBeNull()
      expect((await database.listPdsBlobs({ did })).blobs).toEqual([])
      expect(
        (await database.listPdsBlobs({ did, since: '3kaaaaaaaaaa1' })).blobs
      ).toEqual([])

      // In use: kept by the prune, the unreferenced delete and the restaging.
      const stale = await database.listStalePdsBlobs({
        before: new Date(),
        limit: 100
      })
      const staleCids = stale
        .filter((row) => row.did === did)
        .map((row) => row.cid)
      expect(staleCids).toEqual(['bafy-staged-blob'])
      expect(
        await database.deletePdsBlob({
          did,
          cid: 'bafy-private-blob',
          onlyUnreferenced: true
        })
      ).toBe(false)
      const before = await database.getPdsBlob({
        did,
        cid: 'bafy-private-blob',
        includeUnreferenced: true
      })
      await database.refreshPdsBlobCreatedAt({
        did,
        cid: 'bafy-private-blob',
        createdAt: new Date()
      })
      expect(
        (
          await database.getPdsBlob({
            did,
            cid: 'bafy-private-blob',
            includeUnreferenced: true
          })
        )?.createdAt
      ).toBe(before?.createdAt)
      expect(await database.getPdsBlobUsage({ did })).toEqual({
        totalBytes: 105,
        stagedBytes: 5
      })

      // Readable only through its own space.
      expect(
        await database.getPdsSpaceBlob({
          did,
          spaceId: space.id,
          cid: 'bafy-private-blob'
        })
      ).toMatchObject({ cid: 'bafy-private-blob', size: 100 })
      expect(
        await database.getPdsSpaceBlob({
          did,
          spaceId: other.id,
          cid: 'bafy-private-blob'
        })
      ).toBeNull()
      expect(await database.listPdsSpaceBlobs({ spaceId: space.id })).toEqual({
        cids: ['bafy-private-blob']
      })
      expect(await database.listPdsSpaceBlobs({ spaceId: other.id })).toEqual({
        cids: []
      })
    })

    it('keeps a blob a space record still names when the public record goes, and the reverse', async () => {
      const did = await createRepo()
      const space = await createSpace(did)
      await createBlob(did, 'bafy-both')
      await database.commitPdsRepoWrite({
        did,
        rootCid: 'bafy-root-1',
        rev: '3kaaaaaaaaaa2',
        expectedRev: null,
        blocks: [],
        recordWrites: [
          {
            action: 'create',
            collection: 'app.bsky.feed.post',
            rkey: 'public',
            cid: 'bafy-public',
            blobCids: ['bafy-both']
          }
        ]
      })
      await writeRecord(did, space.id, {
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        rkey: 'private',
        cid: 'bafy-private',
        blobCids: ['bafy-both']
      })
      // Named by a public record too: public, as it already was.
      expect(
        await database.getPdsBlob({ did, cid: 'bafy-both' })
      ).not.toBeNull()

      const publicDelete = await database.commitPdsRepoWrite({
        did,
        rootCid: 'bafy-root-2',
        rev: '3kaaaaaaaaaa3',
        expectedRev: '3kaaaaaaaaaa2',
        blocks: [],
        recordWrites: [
          {
            action: 'delete',
            collection: 'app.bsky.feed.post',
            rkey: 'public'
          }
        ]
      })
      expect(publicDelete).toMatchObject({
        committed: true,
        deletedBlobStorageKeys: []
      })
      // Kept, and private again.
      expect(await database.getPdsBlob({ did, cid: 'bafy-both' })).toBeNull()
      expect(
        await database.getPdsSpaceBlob({
          did,
          spaceId: space.id,
          cid: 'bafy-both'
        })
      ).not.toBeNull()

      // The space record goes too: now nothing names it, so it is deleted.
      const spaceDelete = await writeRecord(did, space.id, {
        expectedRev: '3kaaaaaaaaaa2',
        rev: '3kaaaaaaaaaa3',
        rkey: 'private',
        cid: null,
        prev: 'bafy-private'
      })
      expect(spaceDelete).toMatchObject({
        committed: true,
        deletedBlobStorageKeys: [`pds-blobs/${did}/bafy-both`]
      })
      expect(
        await database.getPdsBlob({
          did,
          cid: 'bafy-both',
          includeUnreferenced: true
        })
      ).toBeNull()

      // And a space write never deletes a blob a public record names.
      await createBlob(did, 'bafy-public-only')
      await database.commitPdsRepoWrite({
        did,
        rootCid: 'bafy-root-3',
        rev: '3kaaaaaaaaaa4',
        expectedRev: '3kaaaaaaaaaa3',
        blocks: [],
        recordWrites: [
          {
            action: 'create',
            collection: 'app.bsky.feed.post',
            rkey: 'public-2',
            cid: 'bafy-public-2',
            blobCids: ['bafy-public-only']
          }
        ]
      })
      await writeRecord(did, space.id, {
        expectedRev: '3kaaaaaaaaaa3',
        rev: '3kaaaaaaaaaa4',
        rkey: 'private-2',
        cid: 'bafy-private-2',
        blobCids: ['bafy-public-only']
      })
      expect(
        await writeRecord(did, space.id, {
          expectedRev: '3kaaaaaaaaaa4',
          rev: '3kaaaaaaaaaa5',
          rkey: 'private-2',
          cid: null,
          prev: 'bafy-private-2'
        })
      ).toMatchObject({ committed: true, deletedBlobStorageKeys: [] })
      expect(
        await database.getPdsBlob({ did, cid: 'bafy-public-only' })
      ).not.toBeNull()
    })
  })

  describe('account deletion', () => {
    const seedSpaceData = async (did: string) => {
      await database.setPdsRepoKemKey({
        did,
        kemKey: 'v1:kem',
        kemKeyDid: 'did:key:zDnaeKem'
      })
      const space = await createSpace(did)
      await createBlob(did, `bafy-del-${did}`)
      await writeRecord(did, space.id, {
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        rkey: 'r',
        cid: 'bafy-r',
        blobCids: [`bafy-del-${did}`]
      })
      await seedSharing(space.id)
      // Another account's space must survive.
      const bystander = await createRepo()
      const kept = await createSpace(bystander)
      await writeRecord(bystander, kept.id, {
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        rkey: 'r',
        cid: 'bafy-kept'
      })
      await seedSharing(kept.id)
      // Its copy of a space another authority runs, a record included.
      await database.commitPdsSpaceWrite({
        did,
        space: {
          uri: spaceUri('did:plc:elsewhere', 'com.example.space', 'self'),
          authorityDid: 'did:plc:elsewhere',
          spaceType: 'com.example.space',
          skey: 'self'
        },
        expectedRev: null,
        rev: '3kaaaaaaaaaa2',
        setHash: SET_HASH,
        ops: [
          {
            collection: 'com.example.note',
            rkey: 'r',
            cid: 'bafy-foreign',
            prev: null,
            value: Buffer.from('foreign')
          }
        ]
      })
      expect(await countSpaceRows(did, [space.id])).toEqual({
        pds_spaces: 2,
        pds_space_records: 2,
        pds_space_record_oplog: 1,
        pds_space_record_blobs: 1,
        pds_space_members: 1,
        pds_space_writers: 1,
        pds_space_notify_registrations: 1
      })
      return { spaceId: space.id, bystander, keptId: kept.id }
    }

    it('deletePdsRepoContent leaves no space rows and clears the KEM key on the tombstone', async () => {
      const did = await createRepo()
      const { spaceId, bystander, keptId } = await seedSpaceData(did)

      const { blobStorageKeys } = await database.deletePdsRepoContent({ did })
      expect(blobStorageKeys).toContain(`pds-blobs/${did}/bafy-del-${did}`)
      expect(await countSpaceRows(did, [spaceId])).toEqual({
        pds_spaces: 0,
        pds_space_records: 0,
        pds_space_record_oplog: 0,
        pds_space_record_blobs: 0,
        pds_space_members: 0,
        pds_space_writers: 0,
        pds_space_notify_registrations: 0
      })
      expect(await database.getPdsRepoKemKey({ did })).toBeNull()
      const row = await db
        .selectFrom('pds_repos')
        .select(['kemKey', 'kemKeyDid', 'kemPublishedAt'])
        .where('did', '=', did)
        .executeTakeFirstOrThrow()
      expect(row).toEqual({
        kemKey: null,
        kemKeyDid: null,
        kemPublishedAt: null
      })

      expect(await countSpaceRows(bystander, [keptId])).toMatchObject({
        pds_space_records: 1,
        pds_space_members: 1,
        pds_space_writers: 1,
        pds_space_notify_registrations: 1
      })
    })

    it('deletePdsRepoData leaves no space rows', async () => {
      const did = await createRepo()
      const { spaceId, bystander, keptId } = await seedSpaceData(did)

      const { blobStorageKeys } = await database.deletePdsRepoData({ did })
      expect(blobStorageKeys).toContain(`pds-blobs/${did}/bafy-del-${did}`)
      expect(await countSpaceRows(did, [spaceId])).toEqual({
        pds_spaces: 0,
        pds_space_records: 0,
        pds_space_record_oplog: 0,
        pds_space_record_blobs: 0,
        pds_space_members: 0,
        pds_space_writers: 0,
        pds_space_notify_registrations: 0
      })
      expect(await database.getPdsRepo({ did })).toBeNull()
      expect(await countSpaceRows(bystander, [keptId])).toMatchObject({
        pds_spaces: 1,
        pds_space_members: 1,
        pds_space_writers: 1,
        pds_space_notify_registrations: 1
      })
    })
  })

  describe('revoked credentials', () => {
    const space = 'at:space/did:plc:revoker/com.example.space/self'
    const now = Date.UTC(2026, 11, 20)

    it('are revoked in their own space until their expiry, a duplicate or repeat included', async () => {
      const isRevoked = (jti: string, at: number, uri = space) =>
        database.isPdsSpaceCredentialRevoked({ space: uri, jti, now: at })

      await database.addPdsSpaceRevokedCredentials({
        space,
        jtis: ['a', 'b', 'a', 'a'],
        expiresAt: now + 1000
      })
      expect(await isRevoked('a', now + 999)).toBe(true)
      expect(await isRevoked('b', now)).toBe(true)
      expect(await isRevoked('a', now + 1000)).toBe(false)
      expect(await isRevoked('c', now)).toBe(false)
      expect(await isRevoked('a', now, `${space}2`)).toBe(false)

      // Told again, with another: the later expiry holds.
      await database.addPdsSpaceRevokedCredentials({
        space,
        jtis: ['c', 'a'],
        expiresAt: now + 5000
      })
      expect(await isRevoked('a', now + 4999)).toBe(true)
      expect(await isRevoked('c', now + 4999)).toBe(true)
      expect(await isRevoked('b', now + 4999)).toBe(false)
    })

    it('takes none, and more than one statement holds', async () => {
      const count = async () =>
        (
          await db
            .selectFrom('pds_space_revoked_credentials')
            .select('credentialKey')
            .execute()
        ).length
      const before = await count()
      await database.addPdsSpaceRevokedCredentials({
        space,
        jtis: [],
        expiresAt: now
      })
      expect(await count()).toBe(before)
      // A name of any length: only its digest is stored.
      const jtis = Array.from({ length: 1200 }, (_, i) => `${i}`.repeat(300))
      await database.addPdsSpaceRevokedCredentials({
        space,
        jtis,
        expiresAt: now + 1000
      })
      expect(await count()).toBe(before + jtis.length)
    })

    it('two calls naming the same credentials in opposite orders both finish', async () => {
      const jtis = Array.from({ length: 100 }, (_, i) => `race-${i}`)
      await Promise.all(
        [jtis, [...jtis].reverse(), jtis, [...jtis].reverse()].map((named) =>
          database.addPdsSpaceRevokedCredentials({
            space,
            jtis: named,
            expiresAt: now + 1000
          })
        )
      )
      expect(
        await database.isPdsSpaceCredentialRevoked({
          space,
          jti: 'race-99',
          now
        })
      ).toBe(true)
    })
  })
})
