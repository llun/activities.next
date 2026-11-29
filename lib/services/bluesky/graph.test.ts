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
import type { Actor } from '@/lib/types/domain/actor'

vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicGraphPage: vi.fn()
}))

const HOSTED_DID = `did:plc:${'h'.repeat(24)}`
const REMOTE_DID = `did:plc:${'r'.repeat(24)}`
const LINKED_DID = `did:plc:${'l'.repeat(24)}`
const linked = { id: 'https://example.com/users/noor' } as Actor
const unlinked = { id: 'https://example.com/users/sam' } as Actor
const hosted = {
  id: blueskyActorId(HOSTED_DID),
  account: { id: 'account-maya' }
} as unknown as Actor
const remote = { id: blueskyActorId(REMOTE_DID) } as Actor

const profileView = (name: string) => ({
  did: `did:plc:${name.padEnd(24, 'z')}`,
  handle: `${name}.bsky.social`,
  displayName: name
})

describe('Bluesky followers and following', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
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
    ['a signed-out visitor, hosted account', null, hosted, false],
    ['an unlinked viewer, hosted account', unlinked, hosted, true],
    ['an unlinked viewer, account elsewhere', unlinked, remote, false],
    ['a linked viewer, account elsewhere', linked, remote, true],
    [
      'a linked viewer, not a Bluesky id',
      linked,
      { id: 'https://example.com/users/maya' } as Actor,
      false
    ]
  ])('decides who may read: %s', async (_name, viewer, target, allowed) => {
    expect(await canReadBlueskyGraph(database, viewer, target)).toBe(allowed)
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

  describe('the list cursor', () => {
    const issued = encodeBlueskyGraphCursor({
      did: HOSTED_DID,
      direction: 'followers',
      cursor: 'appview-cursor'
    })

    it('carries the AppView cursor back for the list it was issued for', () => {
      expect(
        decodeBlueskyGraphCursor(issued, {
          did: HOSTED_DID,
          direction: 'followers'
        })
      ).toBe('appview-cursor')
    })

    it.each([
      ['another account', { did: REMOTE_DID, direction: 'followers' }],
      ['the other list', { did: HOSTED_DID, direction: 'following' }]
    ] as const)('is refused on %s', (_name, expected) => {
      expect(decodeBlueskyGraphCursor(issued, expected)).toBeNull()
    })

    it.each(['42', 'bsky.!!!', `bsky.${'a'.repeat(3000)}`])(
      'refuses %s',
      (value) => {
        expect(
          decodeBlueskyGraphCursor(value, {
            did: HOSTED_DID,
            direction: 'followers'
          })
        ).toBeNull()
      }
    )
  })
})
