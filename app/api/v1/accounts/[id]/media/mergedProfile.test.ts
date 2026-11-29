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
import type { Attachment } from '@/lib/types/domain/attachment'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { urlToId } from '@/lib/utils/urlToId'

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
const START = Date.UTC(2026, 10, 3, 9)

// GET /api/v1/accounts/:id/media for a merged profile: the Media tab's Load
// more, which under All pages both accounts' media.
describe('GET /api/v1/accounts/:id/media on a merged profile', () => {
  // The hosted accounts here are on a domain whose embedded PDS is on.
  let restorePds: () => void = () => undefined
  beforeAll(() => {
    restorePds = setHostedBlueskyPds({ [TEST_DOMAIN]: true })
  })
  afterAll(() => restorePds())

  const { database, db, prepare } = createTestDatabase()
  let maya: Awaited<ReturnType<typeof seedMergedBlueskyProfile>>
  const urls = {} as Record<string, string>

  const image = async (
    actorId: string,
    statusId: string,
    name: string,
    minutes: number
  ) => {
    urls[name] = `https://cdn.example.com/${name}.jpg`
    await database.createAttachment({
      actorId,
      statusId,
      mediaType: 'image/jpeg',
      url: urls[name],
      width: 10,
      height: 10,
      createdAt: START + minutes * MINUTE
    })
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    mockDatabase = database
    maya = await seedMergedBlueskyProfile(database, db, { username: 'maya' })
    await database.createAccount({
      email: `noor@${TEST_DOMAIN}`,
      username: 'noor',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-noor',
      publicKey: 'pub-noor'
    })
    const note = async (name: string, minutes: number) => {
      const id = `${maya.actorId}/statuses/${name}`
      await database.createNote({
        id,
        url: id,
        actorId: maya.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: `<p>${name}</p>`,
        createdAt: START + minutes * MINUTE
      })
      return id
    }
    await image(maya.actorId, await note('harbour', 6), 'harbour', 6)
    const bluesky = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'ridge',
      createdAt: START + 5 * MINUTE
    })
    await image(maya.blueskyActorId, bluesky, 'ridge', 5)
    const pair = await storeMergedPair(database, {
      ...maya,
      rkey: 'trail',
      createdAt: START + 4 * MINUTE
    })
    await image(maya.actorId, pair.postId, 'trail', 4)
    await image(maya.blueskyActorId, pair.copyId, 'trail-copy', 4)
    await image(maya.actorId, await note('market', 3), 'market', 3)
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  const signIn = (email: string | null) =>
    mockGetServerSession.mockResolvedValue(email ? { user: { email } } : null)

  const readAll = async (query: string, limit: number) => {
    const seen: string[] = []
    let cursor: number | undefined
    for (let page = 0; page < 20; page += 1) {
      const params = new URLSearchParams(query)
      params.set('limit', `${limit}`)
      if (cursor) params.set('max_created_at', `${cursor}`)
      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/${urlToId(maya.actorId)}/media?${params}`
        ),
        { params: Promise.resolve({ id: urlToId(maya.actorId) }) }
      )
      expect(response.status).toBe(200)
      const attachments = (await response.json()) as Attachment[]
      seen.push(...attachments.map((item) => item.url))
      // The gallery's own rule: a short page is the last.
      if (attachments.length < limit) return seen
      cursor = attachments[attachments.length - 1].createdAt
    }
    throw new Error('the media did not end')
  }

  it.each([1, 2, 25])(
    'pages All across both accounts in time order, the copy once, %i at a time',
    async (limit) => {
      signIn(`noor@${TEST_DOMAIN}`)
      expect(await readAll('network=all', limit)).toEqual([
        urls.harbour,
        urls.ridge,
        urls.trail,
        urls.market
      ])
    }
  )

  it.each(['', 'network=activitypub'])(
    'serves only the fediverse media otherwise (%s)',
    async (query) => {
      signIn(`noor@${TEST_DOMAIN}`)
      expect(await readAll(query, 2)).toEqual([
        urls.harbour,
        urls.trail,
        urls.market
      ])
    }
  )

  it("serves a signed-out visitor an active hosted account's media too", async () => {
    signIn(null)
    expect(await readAll('network=all', 2)).toEqual([
      urls.harbour,
      urls.ridge,
      urls.trail,
      urls.market
    ])
    const own = await GET(
      new NextRequest(
        `https://llun.test/api/v1/accounts/${urlToId(maya.blueskyActorId)}/media`
      ),
      { params: Promise.resolve({ id: urlToId(maya.blueskyActorId) }) }
    )
    expect(own.status).toBe(200)
    expect(
      ((await own.json()) as Attachment[]).map((item) => item.url)
    ).toEqual([urls.ridge, urls['trail-copy']])
  })

  it.each(HOSTED_BLUESKY_OFF_STATES)(
    'serves a signed-out visitor the fediverse media only while %s',
    async (state) => {
      signIn(null)
      await withHostedBlueskyState(db, maya, state, async () => {
        expect(await readAll('network=all', 2)).toEqual([
          urls.harbour,
          urls.trail,
          urls.market
        ])
        const own = await GET(
          new NextRequest(
            `https://llun.test/api/v1/accounts/${urlToId(maya.blueskyActorId)}/media`
          ),
          { params: Promise.resolve({ id: urlToId(maya.blueskyActorId) }) }
        )
        expect(own.status).toBe(404)
      })
    }
  )
})
