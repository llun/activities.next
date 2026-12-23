import { cidForRawBytes, parseCid } from '@atproto/lex-data'
import { RepoCommit } from '@atproto/space'
import {
  type DidString,
  type NsidString,
  type RecordKeyString,
  SpaceRef
} from '@atproto/syntax'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { writeStoredBlueskySession } from '@/lib/services/bluesky/client'
import {
  MAX_PDS_FOREIGN_SPACES,
  MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY
} from '@/lib/services/pds/constants'
import { deleteMoveOutSession } from '@/lib/services/pds/moveSession'
import { pruneExpiredPdsSpaceOps } from '@/lib/services/pds/retention'
import { getQueue } from '@/lib/services/queue'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'

import {
  type PdsSpaceWriteInput,
  applySpaceWrites,
  clearSpaceRecords,
  createPdsSpaceForAccount,
  deletePdsSpaceForAccount,
  updatePdsSpaceForAccount
} from './repo'

vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))

const DID = 'did:plc:spaceengineengineengine'
const OTHER = 'did:plc:spaceengineotherotherot'
const POLICY = { $type: 'com.atproto.personalspace.policy' }

// A small deterministic generator, so a failing batch can be replayed.
const seeded = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31
  return seed / 2 ** 31
}

describe('Spaces write engine', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  let skey = 0
  const newSpace = async () => {
    const ref = new SpaceRef(
      DID,
      'com.example.test.space' as NsidString,
      `s${++skey}` as RecordKeyString
    )
    await createPdsSpaceForAccount(database, { did: DID, ref, policy: POLICY })
    return ref
  }
  const getSpace = async (ref: SpaceRef) =>
    (await database.getPdsSpace({ did: DID, uri: ref.toString() }))!

  const storedRows = async (spaceId: number) =>
    db
      .selectFrom('pds_space_records')
      .select(['collection', 'rkey', 'cid', 'path'])
      .where('spaceId', '=', spaceId)
      .execute()

  const expectSetHashMatchesRows = async (ref: SpaceRef) => {
    const space = await getSpace(ref)
    const rows = await storedRows(space.id)
    const expected = RepoCommit.fromRecords(
      rows.map((row) => ({
        collection: row.collection as NsidString,
        rkey: row.rkey as RecordKeyString,
        cid: parseCid(row.cid, { flavor: 'cbor' })
      }))
    ).setHash.state()
    expect(Buffer.from(space.setHash ?? new Uint8Array(2048))).toEqual(
      Buffer.from(expected)
    )
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    // Real accounts, so the engine's locked status check sees them active.
    for (const did of [DID, OTHER]) {
      const username = `space${did.slice(-6)}`
      await database.createAccount({
        email: `${username}@space.example`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain: 'space.example',
        privateKey: `priv-${username}`,
        publicKey: `pub-${username}`
      })
      const actor = await database.getActorFromUsername({
        username,
        domain: 'space.example'
      })
      await database.createPdsRepo({
        did,
        actorId: actor!.id,
        domain: 'space.example',
        signingKey: 'v1:signing',
        signingKeyDid: 'did:key:zQ3shSigning'
      })
    }
  })

  afterAll(async () => {
    await testDb.destroy()
  })

  it('keeps the set hash equal to the stored records over random batches, with a rising rev and an op per write', async () => {
    const ref = await newSpace()
    const random = seeded(42)
    const collections = ['x.a.b.c', 'x.a.b', 'com.example.note']
    const live = new Map<string, number>()
    let lastRev = ''
    let ops = 0
    for (let batch = 0; batch < 12; batch++) {
      const writes: PdsSpaceWriteInput[] = []
      const touched = new Set<string>()
      for (let i = 0; i < 1 + Math.floor(random() * 6); i++) {
        const collection = collections[Math.floor(random() * 3)]
        const rkey = `k${Math.floor(random() * 8)}`
        const path = `${collection}/${rkey}`
        if (touched.has(path)) continue
        touched.add(path)
        const record = { $type: collection, n: Math.floor(random() * 1000) }
        if (!live.has(path)) {
          writes.push({ action: 'create', collection, rkey, record })
          live.set(path, 1)
        } else if (random() < 0.5) {
          writes.push({ action: 'update', collection, rkey, record })
        } else {
          writes.push({ action: 'delete', collection, rkey })
          live.delete(path)
        }
      }
      const { rev } = await applySpaceWrites(database, {
        did: DID,
        ref,
        writes
      })
      expect(rev! > lastRev).toBe(true)
      lastRev = rev!
      ops += writes.length
      await expectSetHashMatchesRows(ref)
    }
    const space = await getSpace(ref)
    expect(space.rev).toBe(lastRev)
    expect((await storedRows(space.id)).length).toBe(live.size)
    const { ops: logged } = await database.listPdsSpaceRecordOps({
      spaceId: space.id,
      limit: 1000
    })
    expect(logged).toHaveLength(ops)
  })

  it('lets a batch create a record and then update it, logging both ops', async () => {
    const ref = await newSpace()
    const { rev, results } = await applySpaceWrites(database, {
      did: DID,
      ref,
      writes: [
        {
          action: 'create',
          collection: 'com.example.note',
          rkey: 'a',
          record: { v: 1 }
        },
        {
          action: 'update',
          collection: 'com.example.note',
          rkey: 'a',
          record: { v: 2 }
        }
      ]
    })
    expect(results.map((result) => result.action)).toEqual(['create', 'update'])
    const space = await getSpace(ref)
    const { ops } = await database.listPdsSpaceRecordOps({ spaceId: space.id })
    expect(ops).toMatchObject([
      { rev, idx: 0, prev: null },
      { rev, idx: 1 }
    ])
    expect(ops[1].prev).toBe(ops[0].cid)
    expect(ops[1].cid).toBe((results[1] as { cid: string }).cid)
    await expectSetHashMatchesRows(ref)
  })

  it('refuses a duplicate create and a missing update or delete, storing nothing', async () => {
    const ref = await newSpace()
    const note = (rkey: string) => ({
      action: 'create' as const,
      collection: 'com.example.note',
      rkey,
      record: { v: 1 }
    })
    await applySpaceWrites(database, { did: DID, ref, writes: [note('a')] })
    const before = await getSpace(ref)
    await expect(
      applySpaceWrites(database, {
        did: DID,
        ref,
        writes: [note('b'), note('a')]
      })
    ).rejects.toMatchObject({ code: 'RecordAlreadyExists' })
    await expect(
      applySpaceWrites(database, {
        did: DID,
        ref,
        writes: [
          { action: 'delete', collection: 'com.example.note', rkey: 'x' }
        ]
      })
    ).rejects.toMatchObject({ code: 'RecordNotFound' })
    await expect(
      applySpaceWrites(database, {
        did: DID,
        ref,
        writes: [
          {
            action: 'update',
            collection: 'com.example.note',
            rkey: 'x',
            record: {}
          }
        ]
      })
    ).rejects.toMatchObject({ code: 'RecordNotFound' })
    expect((await getSpace(ref)).rev).toBe(before.rev)
    expect(await storedRows(before.id)).toHaveLength(1)

    // An idempotent delete of a missing record makes no commit.
    await expect(
      applySpaceWrites(database, {
        did: DID,
        ref,
        writes: [
          {
            action: 'delete',
            collection: 'com.example.note',
            rkey: 'x',
            ifExists: true
          }
        ]
      })
    ).resolves.toEqual({ rev: null, results: [{ action: 'delete' }] })
  })

  it('resolves a put to create or update and lets authorize refuse it first', async () => {
    const ref = await newSpace()
    const put = {
      action: 'put' as const,
      collection: 'com.example.note',
      rkey: 'p',
      record: {}
    }
    const seen: string[] = []
    await applySpaceWrites(database, {
      did: DID,
      ref,
      writes: [put],
      authorize: (actions) => seen.push(...actions.map((a) => a.action))
    })
    await expect(
      applySpaceWrites(database, {
        did: DID,
        ref,
        writes: [put],
        authorize: (actions) => {
          seen.push(...actions.map((a) => a.action))
          throw new Error('refused')
        }
      })
    ).rejects.toThrow('refused')
    expect(seen).toEqual(['create', 'update'])
    expect(await storedRows((await getSpace(ref)).id)).toHaveLength(1)
  })

  it('refuses the policy collections and a missing or deleted own space', async () => {
    const ref = await newSpace()
    for (const collection of [
      'com.atproto.space.policy',
      'com.atproto.memberspace.member'
    ]) {
      await expect(
        applySpaceWrites(database, {
          did: DID,
          ref,
          writes: [{ action: 'create', collection, rkey: 'self', record: {} }]
        })
      ).rejects.toMatchObject({ code: 'InvalidRequest' })
    }
    const write = {
      action: 'create' as const,
      collection: 'com.example.note',
      record: {}
    }
    const missing = new SpaceRef(
      DID,
      ref.spaceType,
      'missing' as RecordKeyString
    )
    await expect(
      applySpaceWrites(database, { did: DID, ref: missing, writes: [write] })
    ).rejects.toMatchObject({ code: 'SpaceNotFound' })
    await deletePdsSpaceForAccount(database, { did: DID, ref })
    await expect(
      applySpaceWrites(database, { did: DID, ref, writes: [write] })
    ).rejects.toMatchObject({ code: 'SpaceNotFound' })
    // Deleting it again does nothing; a space that never existed is refused.
    await expect(
      deletePdsSpaceForAccount(database, { did: DID, ref })
    ).resolves.toBeUndefined()
    await expect(
      deletePdsSpaceForAccount(database, { did: DID, ref: missing })
    ).rejects.toMatchObject({ code: 'SpaceNotFound' })
  })

  it('creates the copy of another authority’s space, and the KEM key, with the first commit alone', async () => {
    const publish = vi.fn(async (_message: unknown) => {})
    vi.mocked(getQueue).mockReturnValue({ publish } as never)
    const foreign = (name: string) =>
      new SpaceRef(
        'did:plc:spaceengineelsewhereel22',
        'com.example.test.space' as NsidString,
        name as RecordKeyString
      )
    const collection = 'com.example.note'
    const create = (name: string, rkey = 'one') =>
      applySpaceWrites(database, {
        did: OTHER,
        ref: foreign(name),
        writes: [{ action: 'create', collection, rkey, record: {} }]
      })
    const copy = (name: string) =>
      database.getPdsSpace({ did: OTHER, uri: foreign(name).toString() })

    // Nothing is stored for a write that commits nothing.
    const ref = foreign('first')
    await expect(
      applySpaceWrites(database, {
        did: OTHER,
        ref,
        writes: [{ action: 'update', collection, rkey: 'one', record: {} }]
      })
    ).rejects.toMatchObject({ code: 'RecordNotFound' })
    await expect(
      applySpaceWrites(database, {
        did: OTHER,
        ref,
        writes: [{ action: 'delete', collection, rkey: 'one', ifExists: true }]
      })
    ).resolves.toMatchObject({ rev: null })
    await expect(
      applySpaceWrites(database, {
        did: OTHER,
        ref,
        writes: [{ action: 'create', collection, record: {} }],
        authorize: () => {
          throw new Error('refused')
        }
      })
    ).rejects.toThrow('refused')
    await expect(
      clearSpaceRecords(database, { did: OTHER, ref })
    ).resolves.toEqual({ rev: null })
    expect(await copy('first')).toBeNull()
    expect(await database.getPdsRepoKemKey({ did: OTHER })).toBeNull()
    expect(publish).not.toHaveBeenCalled()

    const { rev } = await create('first')
    const created = (await copy('first'))!
    expect(created).toMatchObject({
      rev,
      authorityDid: ref.spaceDid,
      policy: null
    })
    const kemKey = await database.getPdsRepoKemKey({ did: OTHER })
    expect(kemKey).not.toBeNull()
    // The next writes, sent at once, go to the same copy.
    await Promise.all([create('first', 'two'), create('first', 'three')])
    expect((await copy('first'))!.id).toBe(created.id)
    expect(await storedRows(created.id)).toHaveLength(3)
    expect(await database.getPdsRepoKemKey({ did: OTHER })).toEqual(kemKey)
    expect(await database.listPdsSpaceWriters({ spaceId: created.id })).toEqual(
      []
    )
    expect(publish).toHaveBeenCalledTimes(3)
  })

  it('holds records in so many spaces of other authorities, and so many of one', async () => {
    vi.mocked(getQueue).mockReturnValue({ publish: vi.fn() } as never)
    const did = OTHER
    const [one, two, last] = ['a', 'b', 'c'].map(
      (letter) => `did:plc:spacecap${letter.repeat(16)}`
    )
    const type = 'com.example.test.space'
    const collection = 'com.example.note'
    const ref = (authority: string, skey: string) =>
      new SpaceRef(
        authority as DidString,
        type as NsidString,
        skey as RecordKeyString
      )
    // `count` copies with one record each, as so many first commits leave.
    const fill = async (authority: string, count: number) => {
      const skeys = Array.from({ length: count }, (_, index) => `f${index}`)
      await db
        .insertInto('pds_spaces')
        .values(
          skeys.map((skey) => ({
            did,
            uri: ref(authority, skey).toString(),
            authorityDid: authority,
            spaceType: type,
            skey,
            createdAt: new Date()
          }))
        )
        .execute()
      const rows = await db
        .selectFrom('pds_spaces')
        .select('id')
        .where('did', '=', did)
        .where('authorityDid', '=', authority)
        .where('rev', 'is', null)
        .execute()
      await db
        .insertInto('pds_space_records')
        .values(
          rows.map(({ id }) => ({
            spaceId: id,
            did,
            path: `${collection}/one`,
            collection,
            rkey: 'one',
            cid: 'bafy',
            value: Buffer.from('x'),
            repoRev: '3kaaaaaaaaaa2',
            indexedAt: new Date()
          }))
        )
        .execute()
    }
    const write = (action: 'create' | 'delete', space: SpaceRef, rkey = 'r') =>
      applySpaceWrites(database, {
        did,
        ref: space,
        writes: [{ action, collection, rkey, record: {} } as PdsSpaceWriteInput]
      })
    const committed = { rev: expect.any(String) }
    const refused = { code: 'TooManySpaces', statusCode: 400 }
    // Other tests' copies hold records too.
    const heldBefore = await db
      .selectFrom('pds_space_records')
      .innerJoin('pds_spaces', 'pds_spaces.id', 'pds_space_records.spaceId')
      .select('pds_spaces.id')
      .distinct()
      .where('pds_spaces.did', '=', did)
      .where('pds_spaces.authorityDid', '!=', did)
      .execute()

    await fill(one, MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY - 2)
    await write('create', ref(one, 'x'))
    await write('create', ref(one, 'y'))
    await expect(write('create', ref(one, 'z'))).rejects.toMatchObject(refused)
    expect(
      await database.getPdsSpace({ did, uri: ref(one, 'z').toString() })
    ).toBeNull()
    // One authority's spaces are full; another's still take a record.
    await expect(write('create', ref(two, 'x'))).resolves.toMatchObject(
      committed
    )

    // The last record deleted, or all of them cleared, frees the place once.
    await write('delete', ref(one, 'x'))
    await expect(write('create', ref(one, 'z'))).resolves.toMatchObject(
      committed
    )
    await expect(write('create', ref(one, 'x'))).rejects.toMatchObject(refused)
    await clearSpaceRecords(database, { did, ref: ref(one, 'y') })
    await expect(write('create', ref(one, 'x'))).resolves.toMatchObject(
      committed
    )
    await expect(write('create', ref(one, 'y'))).rejects.toMatchObject(refused)

    let held = heldBefore.length + MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY + 1
    for (let index = 0; held < MAX_PDS_FOREIGN_SPACES; index += 1) {
      const count = Math.min(
        MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY,
        MAX_PDS_FOREIGN_SPACES - held
      )
      await fill(`did:web:filler${index}.example`, count)
      held += count
    }
    await expect(write('create', ref(last, 'x'))).rejects.toMatchObject(refused)
    // A copy with a record still takes more.
    await expect(write('create', ref(two, 'x'), 'r2')).resolves.toMatchObject(
      committed
    )
    await clearSpaceRecords(database, { did, ref: ref(two, 'x') })
    await expect(write('create', ref(last, 'x'))).resolves.toMatchObject(
      committed
    )
  })

  it('accepts a blob the account stored with the type and size the record claims, and no other', async () => {
    const ref = await newSpace()
    const cid = (await cidForRawBytes(Buffer.from('engine blob'))).toString()
    await database.createPdsBlob({
      did: DID,
      cid,
      mimeType: 'image/png',
      size: 11,
      storageKey: `pds-blobs/${DID}/${cid}`
    })
    const withBlob = (size: number) => ({
      action: 'put' as const,
      collection: 'com.example.photo',
      rkey: 'one',
      record: {
        image: {
          $type: 'blob',
          ref: { $link: cid },
          mimeType: 'image/png',
          size
        }
      }
    })
    await expect(
      applySpaceWrites(database, { did: DID, ref, writes: [withBlob(12)] })
    ).rejects.toThrow(`Could not find blob: ${cid}`)
    await applySpaceWrites(database, { did: DID, ref, writes: [withBlob(11)] })
    const space = await getSpace(ref)
    await expect(
      database.listPdsSpaceBlobs({ spaceId: space.id })
    ).resolves.toEqual({ cids: [cid], cursor: undefined })
  })

  it('clears every record at a new rev with an empty op log, and leaves an empty repo alone', async () => {
    const ref = await newSpace()
    await expect(
      clearSpaceRecords(database, { did: DID, ref })
    ).resolves.toEqual({ rev: null })
    await applySpaceWrites(database, {
      did: DID,
      ref,
      writes: [
        {
          action: 'create',
          collection: 'com.example.a',
          rkey: '1',
          record: {}
        },
        { action: 'create', collection: 'com.example.b', rkey: '1', record: {} }
      ]
    })
    const before = await getSpace(ref)
    const asked: string[] = []
    const { rev } = await clearSpaceRecords(database, {
      did: DID,
      ref,
      authorize: (actions) =>
        asked.push(...actions.map((a) => `${a.action} ${a.collection}`))
    })
    expect(asked).toEqual(['delete com.example.a', 'delete com.example.b'])
    expect(rev! > before.rev!).toBe(true)
    const after = await getSpace(ref)
    expect(after.rev).toBe(rev)
    expect(
      new RepoCommit(undefined).setHash.equals(
        RepoCommit.fromState(after.setHash).setHash
      )
    ).toBe(true)
    expect(await storedRows(after.id)).toEqual([])
    await expect(
      database.listPdsSpaceRecordOps({ spaceId: after.id })
    ).resolves.toEqual({ ops: [], cursor: undefined })
  })

  it('lists records in path byte order, which is not collection order', async () => {
    const ref = await newSpace()
    await applySpaceWrites(database, {
      did: DID,
      ref,
      writes: ['x.a.b', 'x.a.b.c', 'x.a.bc'].map((collection) => ({
        action: 'create',
        collection,
        rkey: 'k',
        record: {}
      }))
    })
    const { id } = await getSpace(ref)
    const paths = (
      await database.listPdsSpaceRecords({ spaceId: id })
    ).records.map((record) => `${record.collection}/${record.rkey}`)
    // '.' (0x2e) sorts before '/' (0x2f), and '/' before 'c'.
    expect(paths).toEqual(['x.a.b.c/k', 'x.a.b/k', 'x.a.bc/k'])
    const reversed = await database.listPdsSpaceRecords({
      spaceId: id,
      reverse: true,
      limit: 2
    })
    expect(reversed.records.map((r) => r.collection)).toEqual([
      'x.a.bc',
      'x.a.b'
    ])
    const rest = await database.listPdsSpaceRecords({
      spaceId: id,
      reverse: true,
      cursor: reversed.cursor
    })
    expect(rest.records.map((r) => r.collection)).toEqual(['x.a.b.c'])
  })

  it('creates a space once, with a KEM key, and under no policy it cannot enforce', async () => {
    const ref = new SpaceRef(
      DID,
      'com.example.test.space' as NsidString,
      'once' as RecordKeyString
    )
    await createPdsSpaceForAccount(database, { did: DID, ref, policy: POLICY })
    expect(await database.getPdsRepoKemKey({ did: DID })).not.toBeNull()
    await expect(
      createPdsSpaceForAccount(database, { did: DID, ref, policy: POLICY })
    ).rejects.toMatchObject({ code: 'SpaceAlreadyExists' })
    for (const [$type, code] of [
      ['com.example.policy', 'UnsupportedPolicy'],
      // One that names no app.
      ['com.atproto.managedspace.policy', 'InvalidRequest']
    ]) {
      const other = new SpaceRef(DID, ref.spaceType, 'other' as RecordKeyString)
      await expect(
        createPdsSpaceForAccount(database, {
          did: DID,
          ref: other,
          policy: { $type }
        })
      ).rejects.toMatchObject({ code })
      await expect(
        updatePdsSpaceForAccount(database, { did: DID, ref, policy: { $type } })
      ).rejects.toMatchObject({ code })
    }
    await expect(
      updatePdsSpaceForAccount(database, {
        did: DID,
        ref,
        policy: { ...POLICY, extra: 1 }
      })
    ).resolves.toMatchObject({ allowed: true })
    expect((await getSpace(ref)).policy).toBe(JSON.stringify(POLICY))
  })

  // A space with a record, and a check that every engine entry point is
  // refused with `code` and changes nothing, for an account that `turnOff`
  // stops after its session check passed; `turnOn` undoes it.
  const expectEveryWriteRefused = async (
    name: string,
    code: string,
    turnOff: () => Promise<unknown>,
    turnOn: () => Promise<unknown>
  ) => {
    const ref = await newSpace()
    await applySpaceWrites(database, {
      did: DID,
      ref,
      writes: [{ action: 'create', collection: 'x.a.b', rkey: 'k', record: {} }]
    })
    const before = await getSpace(ref)
    const other = new SpaceRef(
      DID,
      'com.example.test.space' as NsidString,
      `late-${name}` as RecordKeyString
    )
    await turnOff()
    try {
      // One at a time: each waits for the repo lock.
      for (const write of [
        () =>
          applySpaceWrites(database, {
            did: DID,
            ref,
            writes: [
              { action: 'create', collection: 'x.a.b', rkey: 'j', record: {} }
            ]
          }),
        () => clearSpaceRecords(database, { did: DID, ref }),
        () =>
          updatePdsSpaceForAccount(database, { did: DID, ref, policy: POLICY }),
        () => deletePdsSpaceForAccount(database, { did: DID, ref }),
        () =>
          createPdsSpaceForAccount(database, {
            did: DID,
            ref: other,
            policy: POLICY
          })
      ]) {
        await expect(write()).rejects.toMatchObject({ code })
      }
    } finally {
      await turnOn()
    }
    await expect(
      database.getPdsSpace({ did: DID, uri: other.toString() })
    ).resolves.toBeNull()
    expect(await getSpace(ref)).toEqual(before)
  }

  // The session check ran before each change below: the engine still refuses
  // under the repo lock, as the public commit path does.
  it('refuses every write under the lock once the account is turned off or taken down', async () => {
    for (const [status, code] of [
      ['deactivated', 'RepoDeactivated'],
      ['takendown', 'RepoTakendown']
    ] as const) {
      await expectEveryWriteRefused(
        status,
        code,
        () => database.updatePdsRepoStatus({ did: DID, status }),
        () => database.updatePdsRepoStatus({ did: DID, status: 'active' })
      )
    }
  })

  it('refuses every write under the lock once a move out starts', async () => {
    await expectEveryWriteRefused(
      'moving',
      'MoveOutPending',
      () =>
        writeStoredBlueskySession(database, DID, {
          type: 'move-out',
          pdsUrl: 'https://dest.pds.example',
          destDid: 'did:web:dest.pds.example',
          handle: 'engine.dest.pds.example',
          accessJwt: 'a',
          refreshJwt: 'r',
          importedRev: null,
          switchedAt: null
        }),
      () => deleteMoveOutSession(database, DID)
    )
  })

  it('prunes ops older than the retention window', async () => {
    const ref = await newSpace()
    await applySpaceWrites(database, {
      did: DID,
      ref,
      writes: [
        {
          action: 'create',
          collection: 'com.example.note',
          rkey: 'old',
          record: {}
        }
      ]
    })
    const { id } = await getSpace(ref)
    const count = async () =>
      (await database.listPdsSpaceRecordOps({ spaceId: id })).ops.length
    expect(await count()).toBe(1)
    await pruneExpiredPdsSpaceOps(database, {
      now: Date.now() + 60_000,
      retentionMs: 120_000
    })
    expect(await count()).toBe(1)
    await pruneExpiredPdsSpaceOps(database, {
      now: Date.now() + 8 * 24 * 60 * 60 * 1000
    })
    expect(await count()).toBe(0)
  })
})
