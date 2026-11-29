import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import {
  HOSTED_BLUESKY_OFF_STATES,
  seedMergedBlueskyProfile,
  setHostedBlueskyPds,
  storeMergedBlueskyPost,
  storeMergedPair,
  withHostedBlueskyState
} from '@/lib/stub/mergedBlueskyProfile'
import { FollowStatus } from '@/lib/types/domain/follow'
import type { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { urlToId } from '@/lib/utils/urlToId'

import { GET } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

// Never reach Bluesky from a test.
vi.mock('@/lib/services/bluesky/appview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/appview')>()),
  getPublicAuthorFeed: vi.fn().mockResolvedValue({ feed: [] })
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

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    allowEmails: [],
    host: 'llun.test',
    secretPhase: 'test-secret'
  })
}))

const MINUTE = 60_000
const START = Date.UTC(2026, 10, 1, 9)

// GET /api/v1/accounts/:id/statuses for a merged profile (Maya, with her
// hosted Bluesky account) per network, as the web profile pages it.
describe('GET /api/v1/accounts/:id/statuses on a merged profile', () => {
  // The hosted accounts here are on a domain whose embedded PDS is on.
  let restorePds: () => void = () => undefined
  beforeAll(() => {
    restorePds = setHostedBlueskyPds({ [TEST_DOMAIN]: true })
  })
  afterAll(() => restorePds())

  const { database, db, prepare } = createTestDatabase()
  let maya: Awaited<ReturnType<typeof seedMergedBlueskyProfile>>
  const ids = {} as Record<string, string>
  const noorEmail = `noor@${TEST_DOMAIN}`
  const samEmail = `sam@${TEST_DOMAIN}`

  const createViewer = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    return `https://${TEST_DOMAIN}/users/${username}`
  }

  const note = async (
    name: string,
    minutes: number,
    to: string[] = [ACTIVITY_STREAM_PUBLIC]
  ) => {
    const id = `${maya.actorId}/statuses/${name}`
    await database.createNote({
      id,
      url: id,
      actorId: maya.actorId,
      to,
      cc: [],
      text: `<p>${name}</p>`,
      createdAt: START + minutes * MINUTE
    })
    return id
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    mockDatabase = database
    maya = await seedMergedBlueskyProfile(database, db, { username: 'maya' })
    const noorId = await createViewer('noor')
    await createViewer('sam')
    await database.createFollow({
      actorId: noorId,
      targetActorId: maya.actorId,
      inbox: `${noorId}/inbox`,
      sharedInbox: `https://${TEST_DOMAIN}/inbox`,
      status: FollowStatus.enum.Accepted
    })

    // Newest first: a fediverse-only post, a pair whose copy is dated a
    // minute later, a Bluesky-only post, a pair dated together, a
    // followers-only post and an older public post.
    ids.fediverseOnly = await note('fediverse-only', 9)
    const late = await storeMergedPair(database, {
      ...maya,
      rkey: 'pairlate',
      createdAt: START + 7 * MINUTE,
      copyCreatedAt: START + 8 * MINUTE
    })
    ids.lateP = late.postId
    ids.lateQ = late.copyId
    ids.blueskyOnly = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'blueskyonly',
      createdAt: START + 6 * MINUTE
    })
    const tied = await storeMergedPair(database, {
      ...maya,
      rkey: 'pairtied',
      createdAt: START + 5 * MINUTE
    })
    ids.tiedP = tied.postId
    ids.tiedQ = tied.copyId
    ids.followersOnly = await note('followers-only', 4, [
      `${maya.actorId}/followers`
    ])
    ids.older = await note('older', 3)
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    mockGetServerSession.mockResolvedValue(null)
  })

  const signIn = (email: string | null) =>
    mockGetServerSession.mockResolvedValue(email ? { user: { email } } : null)

  const get = async (actorId: string, query: string) =>
    GET(
      new NextRequest(
        `https://llun.test/api/v1/accounts/${urlToId(actorId)}/statuses${query}`
      ),
      { params: Promise.resolve({ id: urlToId(actorId) }) }
    )

  // Every page of the web profile's list, following nextMaxStatusId.
  const readAll = async (
    actorId: string,
    { network, limit }: { network?: string; limit: number }
  ) => {
    const seen: string[] = []
    let maxId: string | null = null
    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({
        format: 'activities_next',
        limit: `${limit}`
      })
      if (network) query.set('network', network)
      if (maxId) query.set('max_id', maxId)
      const response = await get(actorId, `?${query}`)
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        statuses: Status[]
        nextMaxStatusId: string | null
      }
      seen.push(...body.statuses.map((status) => status.id))
      if (!body.nextMaxStatusId) return seen
      maxId = body.nextMaxStatusId
    }
    throw new Error('the list did not end')
  }

  it.each([1, 2, 3, 4, 20])(
    'serves All to a follower once per pair, in time order, across pages of %i',
    async (limit) => {
      signIn(noorEmail)
      expect(await readAll(maya.actorId, { network: 'all', limit })).toEqual([
        ids.fediverseOnly,
        ids.lateP,
        ids.blueskyOnly,
        ids.tiedP,
        ids.followersOnly,
        ids.older
      ])
    }
  )

  it('leaves the followers-only post out of All for a stranger', async () => {
    signIn(samEmail)
    expect(await readAll(maya.actorId, { network: 'all', limit: 2 })).toEqual([
      ids.fediverseOnly,
      ids.lateP,
      ids.blueskyOnly,
      ids.tiedP,
      ids.older
    ])
  })

  it('serves the Bluesky account posts, copies included, under Bluesky', async () => {
    signIn(noorEmail)
    expect(
      await readAll(maya.actorId, { network: 'bluesky', limit: 2 })
    ).toEqual([ids.lateQ, ids.blueskyOnly, ids.tiedQ])
  })

  it.each([undefined, 'activitypub'])(
    'serves only the fediverse posts with network=%s',
    async (network) => {
      signIn(noorEmail)
      expect(await readAll(maya.actorId, { network, limit: 3 })).toEqual([
        ids.fediverseOnly,
        ids.lateP,
        ids.tiedP,
        ids.followersOnly,
        ids.older
      ])
    }
  )

  it('splits the Bluesky replies to someone else onto the Replies tab', async () => {
    signIn(noorEmail)
    const replyId = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'replyout',
      createdAt: START + 2 * MINUTE,
      replyToStatusId:
        'https://bsky.app/profile/did:plc:someoneelsezzzzzzzzzzzzz/post/1'
    })
    const selfReplyId = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'replyself',
      createdAt: START + 1 * MINUTE,
      replyToStatusId: ids.blueskyOnly
    })
    const response = await get(
      maya.actorId,
      '?format=activities_next&network=bluesky&limit=40'
    )
    const body = (await response.json()) as { repliesTabStatusIds: string[] }
    expect(body.repliesTabStatusIds).toContain(replyId)
    expect(body.repliesTabStatusIds).not.toContain(selfReplyId)
    await db
      .deleteFrom('statuses')
      .where('id', 'in', [replyId, selfReplyId])
      .execute()
  })

  it("serves a signed-out visitor an active hosted account's posts, each pair once", async () => {
    signIn(null)
    expect(await readAll(maya.actorId, { network: 'all', limit: 2 })).toEqual([
      ids.fediverseOnly,
      ids.lateP,
      ids.blueskyOnly,
      ids.tiedP,
      ids.older
    ])
    expect(
      await readAll(maya.actorId, { network: 'bluesky', limit: 2 })
    ).toEqual([ids.lateQ, ids.blueskyOnly, ids.tiedQ])
    const own = await get(maya.blueskyActorId, '?limit=40')
    expect(own.status).toBe(200)
    expect(
      ((await own.json()) as { uri: string }[]).map((status) => status.uri)
    ).toEqual([ids.lateQ, ids.blueskyOnly, ids.tiedQ])
  })

  it('checks the hosted account once per signed-out request, not once per post', async () => {
    signIn(null)
    const repoReads = vi.spyOn(database, 'getPdsRepo')
    try {
      const own = await get(maya.blueskyActorId, '?limit=40')
      expect(((await own.json()) as unknown[]).length).toBe(3)
      // The route's gate, then one check for all three posts.
      expect(repoReads).toHaveBeenCalledTimes(2)
      repoReads.mockClear()
      const all = await get(
        maya.actorId,
        '?format=activities_next&network=all&limit=40'
      )
      expect(all.status).toBe(200)
      // The merge, then one check for the page's Bluesky posts.
      expect(repoReads).toHaveBeenCalledTimes(2)
    } finally {
      repoReads.mockRestore()
    }
  })

  it('previews no remote Bluesky parent for a signed-out visitor', async () => {
    const remoteDid = 'did:plc:samremoteaaaaaaaaaaaaaaa'
    const remoteActorId = `https://bsky.app/profile/${remoteDid}`
    await database.upsertBlueskyActor({
      did: remoteDid,
      handle: 'sam.example.com'
    })
    const parentId = await storeMergedBlueskyPost(database, {
      did: remoteDid,
      blueskyActorId: remoteActorId,
      rkey: 'remoteparent',
      createdAt: START + MINUTE
    })
    const replyId = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'replyremote',
      createdAt: START + 2 * MINUTE,
      replyToStatusId: parentId
    })
    const context = async () => {
      const response = await get(
        maya.actorId,
        '?format=activities_next&network=all&limit=40'
      )
      const body = (await response.json()) as {
        statuses: Status[]
        context?: unknown
      }
      expect(body.statuses.map((status) => status.id)).toContain(replyId)
      expect(body.statuses.map((status) => status.id)).not.toContain(parentId)
      return JSON.stringify(body.context ?? null)
    }
    signIn(noorEmail)
    expect(await context()).toContain(parentId)
    signIn(null)
    expect(await context()).not.toContain(parentId)
    await db
      .deleteFrom('statuses')
      .where('id', 'in', [replyId, parentId])
      .execute()
  })

  it.each(HOSTED_BLUESKY_OFF_STATES)(
    'treats a signed-out visitor as before the merge while %s',
    async (state) => {
      signIn(null)
      await withHostedBlueskyState(db, maya, state, async () => {
        for (const network of ['all', 'bluesky']) {
          expect(await readAll(maya.actorId, { network, limit: 40 })).toEqual([
            ids.fediverseOnly,
            ids.lateP,
            ids.tiedP,
            ids.older
          ])
        }
        expect((await get(maya.blueskyActorId, '?limit=40')).status).toBe(404)
      })
    }
  )

  it('ignores network for a stock Mastodon client', async () => {
    signIn(noorEmail)
    const plain = await (await get(maya.actorId, '?limit=40')).text()
    for (const network of ['all', 'bluesky']) {
      expect(
        await (await get(maya.actorId, `?limit=40&network=${network}`)).text()
      ).toBe(plain)
    }
    const uris = (JSON.parse(plain) as { uri: string }[]).map(
      (status) => status.uri
    )
    expect(uris).not.toContain(ids.lateQ)
    expect(uris).not.toContain(ids.blueskyOnly)
  })

  it.each(['?network=everything', '?format=activities_next&network=fediverse'])(
    'refuses an unknown network with 400, like its other parameters (%s)',
    async (query) => {
      signIn(noorEmail)
      expect((await get(maya.actorId, query)).status).toBe(400)
    }
  )

  it('ignores network on a profile without a merge row', async () => {
    signIn(noorEmail)
    const noorId = `https://${TEST_DOMAIN}/users/noor`
    await database.createNote({
      id: `${noorId}/statuses/plain`,
      url: `${noorId}/statuses/plain`,
      actorId: noorId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: '<p>plain</p>'
    })
    const plain = await readAll(noorId, { limit: 40 })
    expect(plain).toEqual([`${noorId}/statuses/plain`])
    expect(await readAll(noorId, { network: 'bluesky', limit: 40 })).toEqual(
      plain
    )
  })

  it("serves the Bluesky account's own posts to a Mastodon client", async () => {
    signIn(noorEmail)
    const response = await get(maya.blueskyActorId, '?limit=40')
    expect(response.status).toBe(200)
    expect(
      ((await response.json()) as { uri: string }[]).map((status) => status.uri)
    ).toEqual([ids.lateQ, ids.blueskyOnly, ids.tiedQ])
  })
})
