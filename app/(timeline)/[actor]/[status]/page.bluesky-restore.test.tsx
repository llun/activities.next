import { renderToStaticMarkup } from 'react-dom/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  getPublicPostThread,
  getPublicPosts
} from '@/lib/services/bluesky/appview'
import { blueskyPostId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { runInReactCacheScope } from '@/lib/testing/reactCacheScope'
import type { Actor } from '@/lib/types/domain/actor'

import { PagedStatusThread } from './PagedStatusThread'
import Page from './page'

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
  getPublicPostThread: vi.fn(),
  getPublicPosts: vi.fn()
}))

// React's cache() memoizes only on the server build, inside a request scope.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  const { serverCache } = await import('@/lib/testing/reactCacheScope')
  return { ...actual, cache: serverCache }
})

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

const did = (name: string) => `did:plc:${name.padEnd(24, 'a')}`

const bskyPostView = (
  name: string,
  rkey: string,
  text: string,
  parentUri?: string
) => ({
  uri: `at://${did(name)}/app.bsky.feed.post/${rkey}`,
  cid: `cid-${rkey}`,
  author: {
    did: did(name),
    handle: `${name}.bsky.social`,
    displayName: name.toUpperCase()
  },
  record: {
    $type: 'app.bsky.feed.post',
    text,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...(parentUri
      ? { reply: { root: { uri: parentUri }, parent: { uri: parentUri } } }
      : null)
  },
  indexedAt: '2026-01-01T00:00:00.000Z'
})

describe('Status page restoring a pruned Bluesky post', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    mockDatabase = database
    await database.createAccount({
      email: `viewer@${TEST_DOMAIN}`,
      username: 'viewer',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-viewer',
      publicKey: 'pub-viewer'
    })
    const viewer = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/viewer`
    })) as Actor
    await database.saveBlueskyAccount({
      actorId: viewer.id,
      did: did('viewer'),
      handle: 'viewer.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: `viewer@${TEST_DOMAIN}` }
    })
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  it('shows a post that is not stored here on its first open, fetched from Bluesky', async () => {
    const pruned = bskyPostView('pruned', 'sx1', 'Pruned post')
    const prunedId = blueskyPostId(did('pruned'), 'sx1')
    vi.mocked(getPublicPosts).mockResolvedValueOnce([pruned])
    vi.mocked(getPublicPostThread).mockResolvedValueOnce({})

    const element = await runInReactCacheScope(async () =>
      Page({
        params: Promise.resolve({
          actor: '@pruned.bsky.social@bsky.app',
          status: encodeURIComponent(prunedId)
        })
      })
    )
    renderToStaticMarkup(element)

    expect(getPublicPosts).toHaveBeenCalledWith([pruned.uri])
    const threadProps = vi.mocked(PagedStatusThread).mock.calls[0][0]
    expect(threadProps.status.id).toBe(prunedId)
  })

  it('sends a signed-out visitor of a post that is not stored here to it on bsky.app', async () => {
    const prunedId = blueskyPostId(did('pruned'), 'sx2')
    mockGetServerAuthSession.mockResolvedValueOnce(null)

    await expect(
      runInReactCacheScope(async () =>
        Page({
          params: Promise.resolve({
            actor: '@pruned.bsky.social@bsky.app',
            status: encodeURIComponent(prunedId)
          })
        })
      )
    ).rejects.toThrow(`NEXT_REDIRECT:${prunedId}`)
    expect(getPublicPosts).not.toHaveBeenCalledWith([
      `at://${did('pruned')}/app.bsky.feed.post/sx2`
    ])
  })

  it('does not send a signed-out visitor to a malformed Bluesky address', async () => {
    const malformed = blueskyPostId('did:plc:bad\nhost', 'sx3')
    mockGetServerAuthSession.mockResolvedValueOnce(null)

    await expect(
      runInReactCacheScope(async () =>
        Page({
          params: Promise.resolve({
            actor: '@pruned.bsky.social@bsky.app',
            status: encodeURIComponent(malformed)
          })
        })
      )
    ).rejects.toThrow('NEXT_NOT_FOUND')
  })
})
