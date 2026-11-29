import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getPublicGraphPage } from '@/lib/services/bluesky/appview'
import {
  BLUESKY_GRAPH_VIEWER_RATE_LIMIT,
  canReadBlueskyGraph,
  decodeBlueskyGraphCursor,
  encodeBlueskyGraphCursor,
  getBlueskyGraphPage
} from '@/lib/services/bluesky/graph'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { seedMergedBlueskyProfile } from '@/lib/stub/mergedBlueskyProfile'
import type { Actor } from '@/lib/types/domain/actor'

vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicGraphPage: vi.fn()
}))

const REMOTE_DID = `did:plc:${'r'.repeat(24)}`
const LINKED_DID = `did:plc:${'l'.repeat(24)}`
const linked = { id: 'https://example.com/users/noor' } as Actor
const unlinked = { id: 'https://example.com/users/sam' } as Actor
const remote = { id: blueskyActorId(REMOTE_DID) } as Actor

const profileView = (name: string) => ({
  did: `did:plc:${name.padEnd(24, 'z')}`,
  handle: `${name}.bsky.social`,
  displayName: name
})

describe('Bluesky followers and following', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  // Maya's Bluesky account, hosted here and merged with her profile.
  let maya: Awaited<ReturnType<typeof seedMergedBlueskyProfile>>
  let hosted: Actor
  let HOSTED_DID: string

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    maya = await seedMergedBlueskyProfile(database, db, { username: 'maya' })
    hosted = (await database.getActorFromId({ id: maya.blueskyActorId }))!
    HOSTED_DID = maya.did
    await database.saveBlueskyAccount({
      actorId: linked.id,
      did: LINKED_DID,
      handle: 'noor.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.mocked(getPublicGraphPage).mockReset()
  })

  it.each([
    ['a signed-out visitor, hosted account', null, 'hosted', false],
    ['an unlinked viewer, hosted account', unlinked, 'hosted', true],
    ['an unlinked viewer, account elsewhere', unlinked, 'remote', false],
    ['a linked viewer, account elsewhere', linked, 'remote', true],
    ['a linked viewer, not a Bluesky id', linked, 'profile', false]
  ] as const)(
    'decides who may read: %s',
    async (_name, viewer, targetName, allowed) => {
      const target = {
        hosted,
        remote,
        profile: { id: maya.actorId } as Actor
      }[targetName]
      expect(await canReadBlueskyGraph(database, viewer, target)).toBe(allowed)
    }
  )

  it.each([
    ['the profile is suspended', 'profile'],
    ['the Bluesky actor is suspended', 'bluesky']
  ] as const)(
    'reads nothing for a hosted account when %s',
    async (_name, which) => {
      const id = which === 'profile' ? maya.actorId : maya.blueskyActorId
      await db
        .updateTable('actors')
        .set({ suspendedAt: new Date() })
        .where('id', '=', id)
        .execute()
      try {
        expect(await canReadBlueskyGraph(database, unlinked, hosted)).toBe(
          false
        )
      } finally {
        await db
          .updateTable('actors')
          .set({ suspendedAt: null })
          .where('id', '=', id)
          .execute()
      }
    }
  )

  it('reads a moved-out account like any account elsewhere: through a linked viewer', async () => {
    const plcOperation = JSON.stringify({
      services: {
        atproto_pds: {
          type: 'AtprotoPersonalDataServer',
          endpoint: 'https://pds.elsewhere.example'
        }
      }
    })
    const repo = await db
      .selectFrom('pds_repos')
      .select(['status', 'handle', 'plcOperation'])
      .where('did', '=', maya.did)
      .executeTakeFirstOrThrow()
    // A finished move-out: the repo is off here and its PLC entry points away.
    await db
      .updateTable('pds_repos')
      .set({ status: 'deactivated', handle: null, plcOperation })
      .where('did', '=', maya.did)
      .execute()
    try {
      expect(await canReadBlueskyGraph(database, linked, hosted)).toBe(true)
      expect(await canReadBlueskyGraph(database, unlinked, hosted)).toBe(false)
    } finally {
      await db
        .updateTable('pds_repos')
        .set(repo)
        .where('did', '=', maya.did)
        .execute()
    }
  })

  it('reads nothing for a hosted account whose account is disabled', async () => {
    await db
      .updateTable('accounts')
      .set({ disabledAt: new Date() })
      .where('id', '=', maya.accountId)
      .execute()
    try {
      expect(await canReadBlueskyGraph(database, linked, hosted)).toBe(false)
    } finally {
      await db
        .updateTable('accounts')
        .set({ disabledAt: null })
        .where('id', '=', maya.accountId)
        .execute()
    }
  })

  it('reads nothing for a hosted account whose repo is turned off', async () => {
    await db
      .updateTable('pds_repos')
      .set({ status: 'deactivated' })
      .where('did', '=', maya.did)
      .execute()
    try {
      expect(await canReadBlueskyGraph(database, unlinked, hosted)).toBe(false)
    } finally {
      await db
        .updateTable('pds_repos')
        .set({ status: 'active' })
        .where('did', '=', maya.did)
        .execute()
    }
  })

  it('stores each listed account, in order, with a publicId', async () => {
    vi.mocked(getPublicGraphPage).mockResolvedValue({
      profiles: [profileView('sam'), { did: 'not-a-did' }, profileView('noor')],
      cursor: 'next-page'
    })
    const page = await getBlueskyGraphPage(database, unlinked, {
      target: hosted,
      direction: 'followers',
      limit: 50
    })
    expect(page).toEqual({
      status: 'ok',
      actorIds: [
        blueskyActorId(profileView('sam').did),
        blueskyActorId(profileView('noor').did)
      ],
      cursor: 'next-page'
    })
    expect(getPublicGraphPage).toHaveBeenCalledWith(HOSTED_DID, 'followers', {
      limit: 50,
      cursor: undefined
    })
    if (page.status !== 'ok') return
    const actors = await database.getActorsFromIds({ ids: page.actorIds })
    expect(actors.every((actor) => Boolean(actor.publicId))).toBe(true)
  })

  it('answers unavailable, never an empty page, when the AppView fails', async () => {
    vi.mocked(getPublicGraphPage).mockRejectedValue(new Error('timeout'))
    expect(
      await getBlueskyGraphPage(database, linked, {
        target: remote,
        direction: 'following',
        cursor: 'abc',
        limit: 50
      })
    ).toEqual({ status: 'unavailable' })
  })

  it('keeps each viewer within 30 reads per 15 minutes', async () => {
    const viewer = { id: 'https://example.com/users/budget' } as Actor
    vi.mocked(getPublicGraphPage).mockResolvedValue({
      profiles: [],
      cursor: null
    })
    for (
      let read = 0;
      read < BLUESKY_GRAPH_VIEWER_RATE_LIMIT.limit;
      read += 1
    ) {
      expect(
        (
          await getBlueskyGraphPage(database, viewer, {
            target: hosted,
            direction: 'followers',
            limit: 50
          })
        ).status
      ).toBe('ok')
    }
    expect(
      await getBlueskyGraphPage(database, viewer, {
        target: hosted,
        direction: 'followers',
        limit: 50
      })
    ).toEqual({ status: 'rate-limited' })
    expect(getPublicGraphPage).toHaveBeenCalledTimes(
      BLUESKY_GRAPH_VIEWER_RATE_LIMIT.limit
    )
  })

  it("shares one budget across an account's profiles", async () => {
    const first = {
      id: 'https://example.com/users/lena',
      account: { id: 'account-lena' }
    } as unknown as Actor
    const second = {
      id: 'https://example.com/users/lena-photos',
      account: { id: 'account-lena' }
    } as unknown as Actor
    vi.mocked(getPublicGraphPage).mockResolvedValue({
      profiles: [],
      cursor: null
    })
    const read = (viewer: Actor) =>
      getBlueskyGraphPage(database, viewer, {
        target: hosted,
        direction: 'followers',
        limit: 50
      })
    for (
      let index = 0;
      index < BLUESKY_GRAPH_VIEWER_RATE_LIMIT.limit;
      index += 1
    ) {
      expect((await read(index % 2 === 0 ? first : second)).status).toBe('ok')
    }
    expect(await read(first)).toEqual({ status: 'rate-limited' })
    expect(await read(second)).toEqual({ status: 'rate-limited' })
  })

  describe('the list cursor', () => {
    const LIST_DID = `did:plc:${'h'.repeat(24)}`
    const issued = encodeBlueskyGraphCursor({
      did: LIST_DID,
      direction: 'followers',
      cursor: 'appview-cursor'
    })

    it('carries the AppView cursor back for the list it was issued for', () => {
      expect(
        decodeBlueskyGraphCursor(issued, {
          did: LIST_DID,
          direction: 'followers'
        })
      ).toBe('appview-cursor')
    })

    it.each([
      ['another account', { did: REMOTE_DID, direction: 'followers' }],
      ['the other list', { did: LIST_DID, direction: 'following' }]
    ] as const)('is refused on %s', (_name, expected) => {
      expect(decodeBlueskyGraphCursor(issued, expected)).toBeNull()
    })

    it.each(['42', 'bsky.!!!', `bsky.${'a'.repeat(3000)}`])(
      'refuses %s',
      (value) => {
        expect(
          decodeBlueskyGraphCursor(value, {
            did: LIST_DID,
            direction: 'followers'
          })
        ).toBeNull()
      }
    )
  })
})
