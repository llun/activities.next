import { renderToStaticMarkup } from 'react-dom/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { getPublicPostThread } from '@/lib/services/bluesky/appview'
import { TEST_DOMAIN } from '@/lib/stub/const'
import {
  HOSTED_BLUESKY_OFF_STATES,
  seedMergedBlueskyProfile,
  setHostedBlueskyPds,
  storeMergedBlueskyPost,
  storeMergedPair,
  withHostedBlueskyState
} from '@/lib/stub/mergedBlueskyProfile'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { PagedStatusThread } from './PagedStatusThread'
import Page, { generateMetadata } from './page'

let mockDatabase: Database | null = null
const mockGetServerAuthSession = vi.fn()

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers())
}))

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  })
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: () => `https://${TEST_DOMAIN}`,
  getConfig: () => ({
    host: TEST_DOMAIN,
    mediaStorage: undefined,
    fitnessStorage: undefined
  })
}))

vi.mock('@/lib/config/mapProvider', () => ({
  getPublicMapProvider: () => ({ type: 'osm' })
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerAuthSession()
}))

vi.mock('@/lib/services/domains/visitedSignUpDomain', () => ({
  getVisitedSignUpDomain: vi.fn(async () => ({
    domain: TEST_DOMAIN,
    displayName: 'Activities',
    source: 'primary',
    open: true,
    allowEmails: []
  }))
}))

vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicPostThread: vi.fn()
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({
    publish: vi.fn().mockResolvedValue(undefined),
    runsInline: false
  })
}))

vi.mock('@/lib/components/layout/mobile-compact-header', () => ({
  MobileCompactHeader: () => null
}))
vi.mock('./Header', () => ({ Header: () => null }))
vi.mock('./StatusLikes', () => ({ StatusLikes: () => null }))
vi.mock('./SignInCallout', () => ({ SignInCallout: () => null }))
vi.mock('./PagedStatusThread', () => ({
  PagedStatusThread: vi.fn(() => null)
}))

// Decision 3: a hosted, active account's Bluesky post has a page for a
// signed-out visitor; nothing remote from Bluesky does, and no AppView read
// happens. Every other state answers as before: the redirect to bsky.app.
describe('Status page for a hosted Bluesky post, signed out', () => {
  // The hosted accounts here are on a domain whose embedded PDS is on.
  let restorePds: () => void = () => undefined
  beforeAll(() => {
    restorePds = setHostedBlueskyPds({ [TEST_DOMAIN]: true })
  })
  afterAll(() => restorePds())

  const testDb = createTestDatabase()
  const { database, db } = testDb
  let maya: Awaited<ReturnType<typeof seedMergedBlueskyProfile>>
  const ids = {} as Record<string, string>
  const START = Date.UTC(2026, 10, 4, 9)
  const REMOTE_DID = 'did:plc:samremoteaaaaaaaaaaaaaaa'
  const REMOTE_ID = `https://bsky.app/profile/${REMOTE_DID}`

  const open = (statusId: string, actor = `@${maya.handle}@bsky.app`) =>
    Page({
      params: Promise.resolve({ actor, status: encodeURIComponent(statusId) })
    })
  const threadProps = () => vi.mocked(PagedStatusThread).mock.calls[0][0]

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    mockDatabase = database
    maya = await seedMergedBlueskyProfile(database, db, { username: 'maya' })
    await database.upsertBlueskyActor({
      did: REMOTE_DID,
      handle: 'sam.example.com'
    })
    const pair = await storeMergedPair(database, {
      ...maya,
      rkey: 'pair',
      createdAt: START
    })
    ids.P = pair.postId
    ids.Q = pair.copyId
    // A reply by a remote Bluesky account under the copy.
    ids.remoteReply = await storeMergedBlueskyPost(database, {
      did: REMOTE_DID,
      blueskyActorId: REMOTE_ID,
      rkey: 'remotereply',
      createdAt: START + 60_000,
      replyToStatusId: ids.Q
    })
    // A post by the hosted account with no replies.
    ids.quiet = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'quiet',
      createdAt: START + 2 * 60_000
    })
    // A hosted reply to a remote Bluesky parent.
    ids.remoteParent = await storeMergedBlueskyPost(database, {
      did: REMOTE_DID,
      blueskyActorId: REMOTE_ID,
      rkey: 'remoteparent',
      createdAt: START + 3 * 60_000
    })
    ids.replyToRemote = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'replytoremote',
      createdAt: START + 4 * 60_000,
      replyToStatusId: ids.remoteParent
    })
    ids.boost = `${maya.actorId}/statuses/boost-copy`
    await database.createAnnounce({
      id: ids.boost,
      actorId: maya.actorId,
      originalStatusId: ids.Q,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: START + 5 * 60_000
    })
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.mocked(getPublicPostThread).mockReset()
    vi.mocked(PagedStatusThread).mockClear()
    mockGetServerAuthSession.mockResolvedValue(null)
  })

  it('shows the post with no remote reply, and one muted line for the hidden replies', async () => {
    renderToStaticMarkup(await open(ids.Q))
    expect(threadProps().status.id).toBe(ids.Q)
    expect(threadProps().descendants ?? []).toEqual([])
    expect(threadProps().hiddenRepliesNote).toBe(
      'Sign in to see replies from Bluesky'
    )
    expect(getPublicPostThread).not.toHaveBeenCalled()
  })

  it('shows no muted line when there are no Bluesky replies', async () => {
    renderToStaticMarkup(await open(ids.quiet))
    expect(threadProps().status.id).toBe(ids.quiet)
    expect(threadProps().hiddenRepliesNote).toBeUndefined()
  })

  it('shows a reply to a remote Bluesky post without that parent', async () => {
    renderToStaticMarkup(await open(ids.replyToRemote))
    expect(threadProps().status.id).toBe(ids.replyToRemote)
    expect(threadProps().ancestors ?? []).toEqual([])
  })

  it('redirects a remote Bluesky post to bsky.app, as before', async () => {
    await expect(
      open(ids.remoteParent, '@sam.example.com@bsky.app')
    ).rejects.toThrow(`NEXT_REDIRECT:${ids.remoteParent}`)
  })

  it('does not serve a boost of the hosted post', async () => {
    await expect(open(ids.boost, `@maya@${TEST_DOMAIN}`)).rejects.toThrow(
      'NEXT_NOT_FOUND'
    )
    // The same address serves it signed in, so the 404 is the gate's.
    mockGetServerAuthSession.mockResolvedValue({ user: { email: maya.email } })
    renderToStaticMarkup(await open(ids.boost, `@maya@${TEST_DOMAIN}`))
    expect(threadProps().status.id).toBe(ids.boost)
  })

  it.each(HOSTED_BLUESKY_OFF_STATES)(
    'redirects to bsky.app, as before, while %s',
    async (state) => {
      await withHostedBlueskyState(db, maya, state, async () => {
        await expect(open(ids.Q)).rejects.toThrow(`NEXT_REDIRECT:${ids.Q}`)
      })
      expect(getPublicPostThread).not.toHaveBeenCalled()
    }
  )

  it('keeps the page out of search engines and its text out of the description', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${maya.handle}@bsky.app`,
        status: encodeURIComponent(ids.Q)
      })
    })
    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.description).not.toContain('On both networks')
    // No oEmbed discovery link: a copy is never unfurled.
    expect(metadata.alternates?.types).toBeUndefined()
    // A fediverse post's page keeps it.
    const fediverse = await generateMetadata({
      params: Promise.resolve({
        actor: `@maya@${TEST_DOMAIN}`,
        status: encodeURIComponent(ids.P)
      })
    })
    expect(fediverse.alternates?.types).toEqual({
      'application/json+oembed': expect.stringContaining('/api/oembed?url=')
    })
  })
})
