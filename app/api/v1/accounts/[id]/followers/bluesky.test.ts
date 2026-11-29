import { NextRequest } from 'next/server'

import { GET as getFollowing } from '@/app/api/v1/accounts/[id]/following/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { getPublicGraphPage } from '@/lib/services/bluesky/appview'
import { encodeBlueskyGraphCursor } from '@/lib/services/bluesky/graph'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { seedMergedBlueskyProfile } from '@/lib/stub/mergedBlueskyProfile'
import { urlToId } from '@/lib/utils/urlToId'

import { GET as getFollowers } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

vi.mock('@/lib/services/bluesky/appview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/appview')>()),
  getPublicGraphPage: vi.fn()
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn().mockReturnValue(undefined)
  })
}))

vi.mock('better-auth/oauth2', () => ({ verifyBearerToken: vi.fn() }))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    allowEmails: [],
    host: 'llun.test',
    secretPhase: 'test-secret'
  })
}))

const SAM_DID = `did:plc:${'s'.repeat(24)}`
const TOM_DID = `did:plc:${'t'.repeat(24)}`
const profileView = (did: string, handle: string) => ({
  did,
  handle,
  displayName: handle.split('.')[0]
})

// GET /api/v1/accounts/:id/followers|following for a Bluesky account hosted
// here: the live AppView list.
describe('Bluesky followers and following in the Mastodon API', () => {
  const { database, db, prepare } = createTestDatabase()
  let maya: Awaited<ReturnType<typeof seedMergedBlueskyProfile>>
  const noorEmail = `noor@${TEST_DOMAIN}`

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    mockDatabase = database
    maya = await seedMergedBlueskyProfile(database, db, { username: 'maya' })
    await database.createAccount({
      email: noorEmail,
      username: 'noor',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-noor',
      publicKey: 'pub-noor'
    })
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.mocked(getPublicGraphPage).mockReset()
    mockGetServerSession.mockResolvedValue({ user: { email: noorEmail } })
  })

  const request = (
    route: typeof getFollowers,
    direction: string,
    query = '',
    actorId = maya.blueskyActorId
  ) =>
    route(
      new NextRequest(
        `https://llun.test/api/v1/accounts/${urlToId(actorId)}/${direction}${query}`,
        { headers: { host: 'llun.test' } }
      ),
      { params: Promise.resolve({ id: urlToId(actorId) }) }
    )

  it('serves the AppView list with publicIds and a next link only', async () => {
    vi.mocked(getPublicGraphPage).mockResolvedValue({
      profiles: [
        profileView(SAM_DID, 'sam.bsky.social'),
        profileView(TOM_DID, 'tom.bsky.social')
      ],
      cursor: 'page-2'
    })
    const response = await request(getFollowers, 'followers', '?limit=2')
    expect(response.status).toBe(200)
    const accounts = (await response.json()) as {
      id: string
      acct: string
      url: string
    }[]
    expect(accounts.map((account) => account.url)).toEqual([
      blueskyActorId(SAM_DID),
      blueskyActorId(TOM_DID)
    ])
    const [sam] = await database.getActorsFromIds({
      ids: [blueskyActorId(SAM_DID)]
    })
    expect(accounts[0].id).toBe(sam.publicId)
    const link = response.headers.get('Link') ?? ''
    expect(link).toContain('rel="next"')
    expect(link).not.toContain('rel="prev"')
    expect(link).toContain(
      `max_id=${encodeURIComponent(
        encodeBlueskyGraphCursor({
          did: maya.did,
          direction: 'followers',
          cursor: 'page-2'
        })
      )}`
    )
    expect(getPublicGraphPage).toHaveBeenCalledWith(maya.did, 'followers', {
      limit: 2,
      cursor: undefined
    })
  })

  it('passes its own cursor back to the AppView', async () => {
    vi.mocked(getPublicGraphPage).mockResolvedValue({
      profiles: [],
      cursor: null
    })
    const cursor = encodeBlueskyGraphCursor({
      did: maya.did,
      direction: 'following',
      cursor: 'page-3'
    })
    const response = await request(
      getFollowing,
      'following',
      `?max_id=${encodeURIComponent(cursor)}`
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([])
    expect(response.headers.get('Link')).toBeNull()
    expect(getPublicGraphPage).toHaveBeenCalledWith(maya.did, 'following', {
      limit: 40,
      cursor: 'page-3'
    })
  })

  it.each([
    ['the other list', 'followers', getFollowing, 'following'],
    ['another account', 'other-account', getFollowers, 'followers'],
    ['nothing of ours (a row id)', 'row-id', getFollowers, 'followers']
  ] as const)(
    'refuses a cursor issued for %s with 400',
    async (_name, issuedFor, route, direction) => {
      const maxId =
        issuedFor === 'row-id'
          ? '42'
          : encodeBlueskyGraphCursor({
              did: issuedFor === 'other-account' ? SAM_DID : maya.did,
              direction: 'followers',
              cursor: 'x'
            })
      const response = await request(
        route,
        direction,
        `?max_id=${encodeURIComponent(maxId)}`
      )
      expect(response.status).toBe(400)
      expect(getPublicGraphPage).not.toHaveBeenCalled()
    }
  )

  it('answers 503, never an empty list, when Bluesky does not answer', async () => {
    vi.mocked(getPublicGraphPage).mockRejectedValue(new Error('timeout'))
    const response = await request(getFollowers, 'followers')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: "Bluesky isn't answering right now"
    })
  })

  it('answers the web list shape with format=activities_next', async () => {
    vi.mocked(getPublicGraphPage).mockResolvedValue({
      profiles: [profileView(SAM_DID, 'sam.bsky.social')],
      cursor: null
    })
    const response = await request(
      getFollowers,
      'followers',
      '?format=activities_next'
    )
    expect(await response.json()).toEqual({
      accounts: [
        expect.objectContaining({
          id: blueskyActorId(SAM_DID),
          username: 'sam.bsky.social',
          domain: 'bsky.app'
        })
      ],
      blockedActorIds: [],
      nextMaxId: null
    })
  })

  it('serves the stored rows, as before, for a suspended hosted account', async () => {
    await db
      .updateTable('actors')
      .set({ suspendedAt: new Date() })
      .where('id', '=', maya.actorId)
      .execute()
    try {
      const response = await request(getFollowers, 'followers')
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual([])
      expect(getPublicGraphPage).not.toHaveBeenCalled()
    } finally {
      await db
        .updateTable('actors')
        .set({ suspendedAt: null })
        .where('id', '=', maya.actorId)
        .execute()
    }
  })

  it.each([
    ['a Bluesky cursor', 'cursor'],
    ['the web list format', 'format']
  ] as const)(
    'answers 503, not the stored rows, to %s once the account is taken down',
    async (_name, kind) => {
      await db
        .updateTable('actors')
        .set({ suspendedAt: new Date() })
        .where('id', '=', maya.actorId)
        .execute()
      try {
        const query =
          kind === 'cursor'
            ? `?max_id=${encodeURIComponent(
                encodeBlueskyGraphCursor({
                  did: maya.did,
                  direction: 'followers',
                  cursor: 'page-2'
                })
              )}`
            : '?format=activities_next'
        const response = await request(getFollowers, 'followers', query)
        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({
          error: "Bluesky isn't answering right now"
        })
        expect(getPublicGraphPage).not.toHaveBeenCalled()
      } finally {
        await db
          .updateTable('actors')
          .set({ suspendedAt: null })
          .where('id', '=', maya.actorId)
          .execute()
      }
    }
  )

  it('makes no AppView call for a signed-out request', async () => {
    mockGetServerSession.mockResolvedValue(null)
    const response = await request(getFollowers, 'followers')
    expect(response.status).toBe(404)
    expect(getPublicGraphPage).not.toHaveBeenCalled()
  })

  it('serves the local rows as before for an account neither hosted here nor readable through a link', async () => {
    await database.upsertBlueskyActor({
      did: TOM_DID,
      handle: 'tom.bsky.social'
    })
    const response = await request(
      getFollowers,
      'followers',
      '',
      blueskyActorId(TOM_DID)
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([])
    expect(getPublicGraphPage).not.toHaveBeenCalled()
  })
})
