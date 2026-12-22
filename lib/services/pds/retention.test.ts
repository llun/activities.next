import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { deterministicTid } from '@/lib/services/bluesky/tid'
import { logger } from '@/lib/utils/logger'

import {
  pruneEmptyPdsSpaceCopies,
  pruneExpiredPdsSpaceSharing
} from './retention'

const HOUR = 60 * 60 * 1000
const NOW = new Date('2026-12-22T12:00:00Z').getTime()

describe('pruneExpiredPdsSpaceSharing', () => {
  const { database, db, prepare, destroy } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await destroy()
  })

  const at = (offset: number) => new Date(NOW + offset)

  it('deletes expired revocations and the registrations nothing is owed to', async () => {
    await db
      .insertInto('pds_space_revoked_credentials')
      .values([
        { credentialKey: 'expired'.padEnd(43, '-'), expiresAt: at(-1000) },
        { credentialKey: 'current'.padEnd(43, '-'), expiresAt: at(1000) }
      ])
      .execute()
    const registrations: [
      token: string,
      expiresAt: Date,
      pendingNotice?: string,
      noticeUntil?: Date
    ][] = [
      ['active', at(HOUR)],
      ['lapsed-recently', at(-71 * HOUR)],
      ['lapsed-long-ago', at(-73 * HOUR)],
      // A pending notice keeps the row until its own deadline.
      ['notice-owed', at(-100 * HOUR), 'registrationExpired', at(HOUR)],
      ['notice-closed', at(HOUR), 'spaceDeleted', at(-1000)]
    ]
    for (const [
      token,
      expiresAt,
      pendingNotice = null,
      noticeUntil = null
    ] of registrations) {
      await db
        .insertInto('pds_space_notify_registrations')
        .values({
          spaceId: 1,
          registrationKey: token.padEnd(43, '-'),
          endpoint: 'https://sync.example',
          token,
          expiresAt,
          pendingNotice,
          noticeUntil
        })
        .execute()
    }

    // One revocation and two registrations.
    expect(await pruneExpiredPdsSpaceSharing(database, { now: NOW })).toBe(3)

    const credentials = await db
      .selectFrom('pds_space_revoked_credentials')
      .select('credentialKey')
      .execute()
    expect(credentials.map((row) => row.credentialKey)).toEqual([
      'current'.padEnd(43, '-')
    ])
    const kept = await db
      .selectFrom('pds_space_notify_registrations')
      .select('token')
      .orderBy('token', 'asc')
      .execute()
    expect(kept.map((row) => row.token)).toEqual([
      'active',
      'lapsed-recently',
      'notice-owed'
    ])

    expect(await pruneExpiredPdsSpaceSharing(database, { now: NOW })).toBe(0)
  })
})

describe('pruneEmptyPdsSpaceCopies', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  const DAY = 24 * HOUR
  const DID = 'did:plc:retentioncopiesretention'
  const OTHER = 'did:plc:retentionotheretretentio'

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    for (const did of [DID, OTHER]) {
      await database.createPdsRepo({
        did,
        actorId: `https://spaces.example/users/${did}`,
        domain: 'spaces.example',
        signingKey: `key-${did}`,
        signingKeyDid: `did:key:${did}`
      })
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await destroy()
  })

  // A copy of `authority`'s space, last written `age` ago.
  const copy = async (
    skey: string,
    age: number,
    {
      did = DID,
      authority = 'did:plc:elsewhereelsewhereelse',
      cid = null as string | null
    } = {}
  ) => {
    const rev = deterministicTid(NOW - age, skey)
    await database.commitPdsSpaceWrite({
      did,
      space: {
        uri: `at:space/${authority}/com.example.space/${skey}`,
        authorityDid: authority,
        spaceType: 'com.example.space',
        skey
      },
      expectedRev: null,
      rev,
      setHash: new Uint8Array(2048),
      ops: [
        {
          collection: 'com.example.note',
          rkey: 'one',
          cid,
          prev: null,
          value: cid ? Buffer.from('x') : null
        } as never
      ]
    })
  }

  const dropOps = () => db.deleteFrom('pds_space_record_oplog').execute()

  const kept = async (did = DID) =>
    (await database.listPdsSpaces({ did })).spaces.map(({ skey }) => skey)

  it('deletes an empty copy once its last op is as old as the op log keeps, and nothing else', async () => {
    await copy('old', 7 * DAY + 1_000)
    await copy('recent', 7 * DAY - 1_000)
    await copy('used', 30 * DAY, { cid: 'bafy-used' })
    await copy('theirs', 30 * DAY, { did: OTHER })
    const own = { did: DID, uri: `at:space/${DID}/com.example.space/own` }
    await database.createPdsSpace({
      ...own,
      authorityDid: DID,
      spaceType: 'com.example.space',
      skey: 'own',
      policy: '{}'
    })
    await db
      .updateTable('pds_spaces')
      .set({ rev: deterministicTid(NOW - 30 * DAY, 'own') })
      .where('uri', '=', own.uri)
      .execute()

    // Its ops are what a reader follows it by, so it stays while it has any.
    expect(await pruneEmptyPdsSpaceCopies(database, { now: NOW })).toBe(0)
    await dropOps()
    expect(await pruneEmptyPdsSpaceCopies(database, { now: NOW })).toBe(2)
    expect((await kept()).toSorted()).toEqual(['own', 'recent', 'used'])
    expect(await kept(OTHER)).toEqual([])
    expect(await pruneEmptyPdsSpaceCopies(database, { now: NOW })).toBe(0)
  })

  it('keeps a copy written to after it was listed, and goes on when an account is busy', async () => {
    const error = vi.spyOn(logger, 'error').mockReturnValue(undefined)
    await copy('raced', 30 * DAY)
    await copy('locked', 30 * DAY, { did: OTHER })
    await copy('gone', 30 * DAY)
    await dropOps()
    const { deleteEmptyPdsSpaceCopies } = database
    vi.spyOn(database, 'deleteEmptyPdsSpaceCopies').mockImplementation(
      async (params) => {
        if (params.did === OTHER) throw new Error('busy')
        await db
          .updateTable('pds_spaces')
          .set({ rev: deterministicTid(NOW, 'raced') })
          .where('skey', '=', 'raced')
          .execute()
        return deleteEmptyPdsSpaceCopies(params)
      }
    )
    expect(await pruneEmptyPdsSpaceCopies(database, { now: NOW })).toBe(1)
    expect(await kept()).toContain('raced')
    expect(await kept()).not.toContain('gone')
    expect(await kept(OTHER)).toEqual(['locked'])
    expect(error).toHaveBeenCalledTimes(1)
  })
})
