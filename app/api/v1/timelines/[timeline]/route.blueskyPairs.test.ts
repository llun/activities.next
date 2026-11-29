/** @vitest-size medium */
import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { Timeline } from '@/lib/services/timelines/types'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { GET } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

vi.mock('@/lib/config', () => ({
  getConfig: () => ({
    allowEmails: [],
    host: 'llun.test',
    secretPhase: 'test-secret'
  })
}))

const DOMAIN = 'llun.test'

// A Mastodon app's Home groups a post and its Bluesky copy like the web's
// All view, and its publicId cursors page across a dropped copy.
describe('GET /api/v1/timelines/home with a post and its Bluesky copy', () => {
  const { database, prepare } = createTestDatabase()
  const BASE = Date.now() - 60 * 60 * 1000
  const maya = `https://${DOMAIN}/users/mayapair`
  const noor = `https://${DOMAIN}/users/noorpair`
  const did = 'did:plc:mayapairqqqqqqqqqqqqqqqq'
  // Newest first, as Home serves it once grouped.
  let expected: string[] = []
  let publicIdOf: Map<string, string>

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    mockDatabase = database
    for (const username of ['mayapair', 'noorpair']) {
      await database.createAccount({
        email: `${username}@${DOMAIN}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain: DOMAIN,
        privateKey: `priv-${username}`,
        publicKey: `pub-${username}`
      })
    }
    const handle = `mayapair.pds.${DOMAIN}`
    await database.initializePdsRepo({
      did,
      actorId: maya,
      domain: DOMAIN,
      signingKey: 'v1:key',
      signingKeyDid: 'did:key:zQ3shmayapair',
      rootCid: 'bafy-root',
      rev: '3k00000000001',
      handle,
      blocks: [],
      events: []
    })
    await database.saveBlueskyAccount({
      actorId: maya,
      did,
      handle,
      pdsUrl: `https://${DOMAIN}`,
      authType: 'hosted',
      domainHandle: false
    })
    const bluesky = (await database.upsertBlueskyActor({
      did,
      handle
    })) as string

    const note = async (name: string) => {
      const id = `${maya}/statuses/${name}`
      await database.createNote({
        id,
        url: id,
        actorId: maya,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: name
      })
      return id
    }
    const pair = async (rkey: string, at: number) => {
      const p = await note(rkey)
      await database.claimBlueskyCrosspost({ statusId: p, actorId: maya, did })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: p
      })
      await database.markBlueskyCrosspostPosted({
        statusId: p,
        attemptId: attemptId!,
        uri: `at://${did}/app.bsky.feed.post/${rkey}`,
        cid: `cid-${rkey}`
      })
      const q = (await database.upsertBlueskyPost({
        uri: `at://${did}/app.bsky.feed.post/${rkey}`,
        cid: `cid-${rkey}`,
        did,
        rkey,
        actorId: bluesky,
        text: `<p>${rkey}</p>`,
        createdAt: at,
        attachments: []
      }))!.statusId
      return { p, q }
    }
    const home = async (statusId: string, createdAt: number) =>
      database.createTimelineStatus({
        actorId: noor,
        status: (await database.getStatus({ statusId }))!,
        timeline: Timeline.MAIN,
        createdAt
      })

    const newer = await note('newer')
    const first = await pair('3kroutefirst', BASE + 5000)
    const second = await pair('3kroutesecond', BASE + 3000)
    const older = await note('older')
    // P then Q for the first pair, Q then P for the second.
    await home(newer, BASE + 6000)
    await home(first.p, BASE + 5001)
    await home(first.q, BASE + 5000)
    await home(second.q, BASE + 3001)
    await home(second.p, BASE + 3000)
    await home(older, BASE + 1000)

    const all = [newer, first.p, first.q, second.q, second.p, older]
    const statuses = await database.getStatusesByIds({ statusIds: all })
    publicIdOf = new Map(
      statuses.map((status) => [status.id, status.publicId as string])
    )
    expected = [newer, first.p, second.p, older].map(
      (id) => publicIdOf.get(id) as string
    )
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    mockGetServerSession.mockResolvedValue({
      user: { email: `noorpair@${DOMAIN}` }
    })
  })

  const request = async (params: Record<string, string>) => {
    const url = new URL(`https://${DOMAIN}/api/v1/timelines/home`)
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value)
    }
    const response = await GET(new NextRequest(url.toString()), {
      params: Promise.resolve({ timeline: 'home' })
    })
    expect(response.status).toBe(200)
    return response
  }
  const linkCursor = (response: Response, rel: 'next' | 'prev') => {
    const match = (response.headers.get('Link') ?? '').match(
      new RegExp(`(max_id|min_id)=([^&>]+)>; rel="${rel}"`)
    )
    return match ? match[2] : null
  }
  const clientIds = async (response: Response) =>
    ((await response.json()) as { id: string }[]).map((status) => status.id)

  it.each([1, 2, 3])(
    'pages down with max_id (limit %i) and serves each pair once',
    async (limit) => {
      const seen: string[] = []
      let maxId: string | null = null
      for (let page = 0; page < 10; page++) {
        const response = await request({
          limit: String(limit),
          ...(maxId ? { max_id: maxId } : {})
        })
        seen.push(...(await clientIds(response)))
        maxId = linkCursor(response, 'next')
        if (!maxId) break
      }
      expect(seen).toEqual(expected)
    }
  )

  it('pages up with min_id from the oldest post, and since_id skips the copies', async () => {
    const seen: string[] = []
    let minId: string | null = expected[expected.length - 1]
    for (let page = 0; page < 10 && minId; page++) {
      const response = await request({ limit: '1', min_id: minId })
      const page_ = await clientIds(response)
      if (page_.length === 0) break
      seen.unshift(...page_)
      minId = linkCursor(response, 'prev')
    }
    expect(seen).toEqual(expected.slice(0, -1))

    const since = await request({ since_id: expected[expected.length - 1] })
    expect(await clientIds(since)).toEqual(expected.slice(0, -1))
  })

  it('returns the same set as the web All view', async () => {
    const mastodon = await clientIds(await request({}))
    const web = await request({ format: 'activities_next' })
    const webIds = (
      (await web.json()) as { statuses: { id: string }[] }
    ).statuses.map((status) => publicIdOf.get(status.id))
    expect(mastodon).toEqual(expected)
    expect(webIds).toEqual(expected)
  })
})
