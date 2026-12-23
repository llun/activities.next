/** @vitest-size medium */
import { NextRequest } from 'next/server'

import {
  SEARCH_RESOLVE_LIMIT,
  checkSearchResolveRateLimit,
  resetSearchResolveRateLimitForTests
} from '@/app/api/v2/search/rateLimit'
import { resetRefreshRemoteActorStateForTesting } from '@/lib/services/actors/refreshRemoteActor'

import { GET } from './route'

const mockSearchAccountIds = vi.fn()
const mockGetMastodonActorsFromIds = vi.fn()
const mockGetActorFromId = vi.fn()
const mockGetActorFromUsername = vi.fn()
const mockGetWebfingerSelf = vi.fn()
const mockRecordActorIfNeeded = vi.fn()
const mockIsCurrentActorFollowing = vi.fn()
const mockGetServerSession = vi.fn()
const mockGetAllServerSettings = vi.fn()
const mockStoredToken = vi.fn()
const mockGetDomainBlockForDomain = vi.fn()
const mockGetBlueskyAccount = vi.fn()
const mockResolveBlueskyProfile = vi.fn()

const oauthActor = {
  id: 'https://llun.test/users/oauth-user',
  username: 'oauth-user',
  domain: 'llun.test',
  followersUrl: 'https://llun.test/users/oauth-user/followers',
  inboxUrl: 'https://llun.test/users/oauth-user/inbox',
  sharedInboxUrl: 'https://llun.test/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 1,
  publicKey: 'public-key',
  updatedAt: 1,
  // A token's actor is a local profile of the account it was issued to.
  account: {
    id: 'oauth-account',
    email: 'oauth-account@llun.test',
    emailVerified: true,
    createdAt: 1,
    updatedAt: 1
  }
}

vi.mock('@/lib/database', () => ({
  getDatabase: () => ({
    getPaidDomainNames: async () => [],
    getOAuthAccessTokenByHash: () => mockStoredToken(),
    searchAccountIds: mockSearchAccountIds,
    getMastodonActorsFromIds: mockGetMastodonActorsFromIds,
    getActorFromId: mockGetActorFromId,
    getActorFromUsername: mockGetActorFromUsername,
    isCurrentActorFollowing: mockIsCurrentActorFollowing,
    // Read by the served-domain check through the server-settings resolver.
    getAllServerSettings: mockGetAllServerSettings,
    getDomainBlockForDomain: mockGetDomainBlockForDomain,
    getBlueskyAccount: mockGetBlueskyAccount
  })
}))

vi.mock('@/lib/services/bluesky/profiles', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveBlueskyProfile: (...args: unknown[]) =>
    mockResolveBlueskyProfile(...args)
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: () => 'https://llun.test',
  getConfig: () => ({ host: 'llun.test', trustedHosts: ['alias.llun.test'] })
}))

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

vi.mock('@/lib/activities/getWebfingerSelf', () => ({
  getWebfingerSelf: (...args: unknown[]) => mockGetWebfingerSelf(...args)
}))

vi.mock('@/lib/actions/utils', () => ({
  recordActorIfNeeded: (...args: unknown[]) => mockRecordActorIfNeeded(...args)
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

const context = { params: Promise.resolve({}) }

describe('GET /api/v1/accounts/search', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetRefreshRemoteActorStateForTesting()
    mockGetAllServerSettings.mockReset()
    mockGetAllServerSettings.mockResolvedValue([])
    mockGetDomainBlockForDomain.mockResolvedValue(null)
    mockGetBlueskyAccount.mockResolvedValue(null)
    mockGetServerSession.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: oauthActor.id,
      scopes: 'read:accounts'
    })
    mockGetActorFromId.mockImplementation(({ id }) =>
      Promise.resolve(id === oauthActor.id ? oauthActor : null)
    )
    mockGetActorFromUsername.mockResolvedValue(null)
    mockSearchAccountIds.mockResolvedValue([
      'https://remote.test/users/alice',
      'https://remote.test/users/bob'
    ])
    mockIsCurrentActorFollowing.mockResolvedValue(false)
    mockGetMastodonActorsFromIds.mockImplementation(({ ids }) =>
      Promise.resolve(ids.map((id: string) => ({ id, username: id })))
    )
  })

  it('delegates indexed account search with offset and following filters', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=runner&limit=2&offset=1&following=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'runner',
      limit: 2,
      offset: 1,
      localDomain: 'llun.test',
      exactActorIds: [],
      followingActorId: oauthActor.id
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: ['https://remote.test/users/alice', 'https://remote.test/users/bob']
    })
  })

  it('resolves an unknown remote handle via webfinger before the indexed search', async () => {
    const resolvedActor = { id: 'https://remote.test/users/charlie' }
    mockGetWebfingerSelf.mockResolvedValue(resolvedActor.id)
    mockRecordActorIfNeeded.mockResolvedValue(resolvedActor)
    mockSearchAccountIds.mockResolvedValue([
      resolvedActor.id,
      'https://remote.test/users/alice'
    ])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=@Charlie@Remote.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'Charlie',
      domain: 'remote.test'
    })
    expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
      account: 'Charlie@remote.test'
    })
    expect(mockSearchAccountIds).toHaveBeenCalledTimes(1)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: '@Charlie@Remote.test',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: [resolvedActor.id]
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [resolvedActor.id, 'https://remote.test/users/alice']
    })
  })

  it('searches the renamed account by its old handle and immutable actor URL', async () => {
    const actor = {
      id: 'https://old.example/users/original',
      username: 'current-name',
      domain: 'llun.test',
      privateKey: 'private-key',
      account: { id: 'account-id' }
    }
    const account = {
      id: actor.id,
      username: 'current-name',
      acct: 'current-name',
      url: actor.id
    }
    mockGetActorFromUsername.mockResolvedValue(actor)
    mockSearchAccountIds.mockResolvedValue([actor.id])
    mockGetMastodonActorsFromIds.mockResolvedValue([account])

    const oldHandleResponse = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=original%40old.example&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(oldHandleResponse.status).toBe(200)
    expect(await oldHandleResponse.json()).toMatchObject([
      { username: 'current-name' }
    ])
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'original',
      domain: 'old.example'
    })
    expect(mockSearchAccountIds).toHaveBeenCalledWith(
      expect.objectContaining({ exactActorIds: [actor.id] })
    )

    mockGetActorFromUsername.mockReset()
    mockGetActorFromId.mockImplementation(({ id }) =>
      Promise.resolve(
        id === actor.id ? actor : id === oauthActor.id ? oauthActor : null
      )
    )
    mockSearchAccountIds.mockClear()
    mockGetMastodonActorsFromIds.mockResolvedValue([account])

    const actorUrlResponse = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=https%3A%2F%2Fold.example%2Fusers%2Foriginal&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(actorUrlResponse.status).toBe(200)
    expect(await actorUrlResponse.json()).toMatchObject([
      { username: 'current-name' }
    ])
    expect(mockGetActorFromId).toHaveBeenCalledWith({ id: actor.id })
    expect(mockGetActorFromUsername).not.toHaveBeenCalled()
    expect(mockSearchAccountIds).toHaveBeenCalledWith(
      expect.objectContaining({ exactActorIds: [actor.id] })
    )
  })

  it('refreshes a known remote handle instead of webfingering it', async () => {
    const storedActor = {
      id: 'https://remote.test/users/charlie',
      account: null,
      privateKey: ''
    }
    mockGetActorFromUsername.mockResolvedValue(storedActor)
    mockRecordActorIfNeeded.mockResolvedValue(storedActor)
    mockSearchAccountIds.mockResolvedValue([storedActor.id])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=charlie@remote.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    // The stored remote actor is refreshed before serialization so the
    // response carries current remote profile data and counts.
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: storedActor.id,
      database: expect.anything(),
      signingActor: expect.objectContaining({ id: oauthActor.id })
    })
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'charlie@remote.test',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: [storedActor.id]
    })
  })

  it('delegates local exact username resolution to indexed search', async () => {
    const localActor = { id: 'https://llun.test/users/local-runner' }
    mockSearchAccountIds.mockResolvedValue([localActor.id])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=local-runner&following=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).not.toHaveBeenCalled()
    expect(mockIsCurrentActorFollowing).not.toHaveBeenCalled()
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'local-runner',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: [],
      followingActorId: oauthActor.id
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [localActor.id]
    })
  })

  it('does not resolve remote handles after the first page', async () => {
    mockSearchAccountIds.mockResolvedValue(['https://remote.test/users/alice'])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=@charlie@remote.test&resolve=true&offset=1',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: '@charlie@remote.test',
      limit: 40,
      offset: 1,
      localDomain: 'llun.test',
      exactActorIds: []
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: ['https://remote.test/users/alice']
    })
  })

  it('resolves exact actor when query is an ActivityPub actor URL', async () => {
    const localActor = {
      id: 'https://llun.test/users/test1',
      username: 'test1',
      domain: 'llun.test',
      account: { id: 'test1' }
    }
    mockGetActorFromUsername.mockResolvedValue(localActor)
    mockSearchAccountIds.mockResolvedValue([localActor.id])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=https%3A%2F%2Fllun.test%2Fusers%2Ftest1&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'test1',
      domain: 'llun.test'
    })
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'https://llun.test/users/test1',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: [localActor.id]
    })
  })

  it('clamps deep search offsets to the maximum', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=runner&offset=10001',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'runner',
      limit: 40,
      offset: 10000,
      localDomain: 'llun.test',
      exactActorIds: []
    })
  })

  it('does not webfinger a mixed-case handle whose actor is already stored', async () => {
    const storedActor = {
      id: 'https://remote.test/users/Charlie',
      account: null,
      privateKey: ''
    }
    mockGetActorFromUsername.mockResolvedValue(storedActor)
    mockRecordActorIfNeeded.mockResolvedValue(storedActor)
    mockSearchAccountIds.mockResolvedValue([storedActor.id])
    mockGetMastodonActorsFromIds.mockResolvedValue([
      {
        id: storedActor.id,
        username: 'Charlie',
        acct: 'Charlie@remote.test'
      }
    ])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=@Charlie@Remote.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    // Domain is normalized to lowercase by parseAccountHandle before lookup.
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'Charlie',
      domain: 'remote.test'
    })
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    // Stored remote actors are refreshed before serialization.
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: storedActor.id,
      database: expect.anything(),
      signingActor: expect.objectContaining({ id: oauthActor.id })
    })
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: '@Charlie@Remote.test',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: [storedActor.id]
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [storedActor.id]
    })
  })

  it('skips exact-handle resolution for bare non-handle queries', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=runner&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).not.toHaveBeenCalled()
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'runner',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: []
    })
  })

  it('does not refresh a stored local actor but still pins it as the exact match', async () => {
    const localActor = {
      id: 'https://llun.test/users/charlie',
      account: { id: 'account-id' },
      privateKey: 'private-key'
    }
    mockGetActorFromUsername.mockResolvedValue(localActor)
    mockSearchAccountIds.mockResolvedValue([localActor.id])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=charlie@llun.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'charlie@llun.test',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: [localActor.id]
    })
  })

  it('falls back to the indexed results when recording a webfinger-resolved actor fails', async () => {
    mockGetWebfingerSelf.mockResolvedValue('https://blocked.test/users/actor')
    mockRecordActorIfNeeded.mockRejectedValue(
      new Error('domain is blocked for federation')
    )

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=@actor@blocked.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: '@actor@blocked.test',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: []
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: ['https://remote.test/users/alice', 'https://remote.test/users/bob']
    })
  })

  it('webfingers unknown remote handles and includes them as exact matches', async () => {
    const resolvedActor = { id: 'https://remote.test/users/charlie' }
    mockGetWebfingerSelf.mockResolvedValue(resolvedActor.id)
    mockRecordActorIfNeeded.mockResolvedValue(resolvedActor)
    mockSearchAccountIds.mockResolvedValue([
      resolvedActor.id,
      'https://llun.test/users/charlie-brown'
    ])
    mockGetMastodonActorsFromIds.mockResolvedValue([
      {
        id: resolvedActor.id,
        username: 'charlie',
        acct: 'charlie@remote.test'
      },
      {
        id: 'https://llun.test/users/charlie-brown',
        username: 'charlie-brown',
        acct: 'charlie-brown@llun.test'
      }
    ])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=@charlie@remote.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
      account: 'charlie@remote.test'
    })
    expect(mockSearchAccountIds).toHaveBeenCalledTimes(1)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: '@charlie@remote.test',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: [resolvedActor.id]
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenLastCalledWith({
      ids: [resolvedActor.id, 'https://llun.test/users/charlie-brown'],
      signedIn: true
    })
  })

  it('scopes searchAccountIds localDomain to a trusted forwarded host', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v1/accounts/search?q=runner', {
        headers: {
          Authorization: 'Bearer read-accounts-token',
          'x-forwarded-host': 'alias.llun.test'
        }
      }),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'runner',
      limit: 40,
      offset: 0,
      localDomain: 'alias.llun.test',
      exactActorIds: []
    })
  })

  it('does not webfinger an unknown handle on a trusted local domain', async () => {
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorFromUsername.mockResolvedValue(null)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=unknown%40alias.llun.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'unknown',
      domain: 'alias.llun.test'
    })
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'unknown@alias.llun.test',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      exactActorIds: []
    })
  })

  // `federation.allowActorDomains` is not "our domains": in allowlist mode
  // the admin form lists remote servers there, so an unknown handle on one is
  // still resolved remotely.
  it('webfingers an unknown handle on a remote server in allowActorDomains', async () => {
    mockGetAllServerSettings.mockResolvedValue([
      {
        key: 'federation.allowActorDomains',
        value: ['llun.test', 'mastodon.example']
      }
    ])
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorFromUsername.mockResolvedValue(null)
    mockGetWebfingerSelf.mockResolvedValue(null)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/search?q=unknown%40mastodon.example&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
      account: 'unknown@mastodon.example'
    })
  })

  it('rejects an over-long query with 400 before touching the database', async () => {
    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v1/accounts/search?q=${'a'.repeat(1025)}`,
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      ),
      context
    )

    expect(response.status).toBe(400)
    expect(mockSearchAccountIds).not.toHaveBeenCalled()
  })

  describe('Bluesky handles through Bridgy Fed', () => {
    const bridgedActor = {
      id: 'https://bsky.brid.gy/ap/did:plc:abcdefghijklmnopqrstuvwx',
      username: 'river.bsky.social',
      domain: 'bsky.brid.gy'
    }
    const search = (q: string) =>
      GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/search?q=${encodeURIComponent(q)}&resolve=true`,
          { headers: { Authorization: 'Bearer read-accounts-token' } }
        ),
        context
      )

    it.each([
      'river.bsky.social',
      '@River.bsky.social',
      'https://bsky.app/profile/river.bsky.social'
    ])(
      'webfingers %s at the bridge and pins it beside the indexed results',
      async (q) => {
        mockGetWebfingerSelf.mockResolvedValue(bridgedActor.id)
        mockRecordActorIfNeeded.mockResolvedValue(bridgedActor)

        const response = await search(q)

        expect(response.status).toBe(200)
        expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
          account: 'river.bsky.social@bsky.brid.gy'
        })
        expect(mockSearchAccountIds).toHaveBeenCalledWith(
          expect.objectContaining({ q, exactActorIds: [bridgedActor.id] })
        )
        expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
          signedIn: true,
          ids: [
            'https://remote.test/users/alice',
            'https://remote.test/users/bob'
          ]
        })
      }
    )

    it('records the bridged actor straight from a bsky.app link with a DID', async () => {
      mockRecordActorIfNeeded.mockResolvedValue(bridgedActor)

      await search('https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx')

      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockRecordActorIfNeeded).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: bridgedActor.id })
      )
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({ exactActorIds: [bridgedActor.id] })
      )
    })

    it('prefers a local dotted username and never asks the bridge', async () => {
      const localActor = { id: 'https://llun.test/users/trail.runner' }
      mockGetActorFromUsername.mockImplementation(async ({ domain }) =>
        domain === 'llun.test' ? localActor : null
      )
      mockSearchAccountIds.mockResolvedValue([localActor.id])

      const response = await search('@trail.runner')

      expect(response.status).toBe(200)
      expect(mockGetActorFromUsername).toHaveBeenCalledWith({
        username: 'trail.runner',
        domain: 'llun.test'
      })
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({
          q: '@trail.runner',
          exactActorIds: [localActor.id]
        })
      )
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: [localActor.id]
      })
    })

    it('degrades to the indexed results when the account is not bridged', async () => {
      mockGetWebfingerSelf.mockResolvedValue(null)

      const response = await search('quiet.example.com')

      expect(response.status).toBe(200)
      expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
        account: 'quiet.example.com@bsky.brid.gy'
      })
      expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({ exactActorIds: [] })
      )
    })

    it('does not contact the bridge when the instance suspends bsky.brid.gy', async () => {
      mockGetDomainBlockForDomain.mockResolvedValue({
        domain: 'bsky.brid.gy',
        severity: 'suspend'
      })

      const response = await search('river.bsky.social')

      expect(response.status).toBe(200)
      expect(mockGetDomainBlockForDomain).toHaveBeenCalledWith('bsky.brid.gy')
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockGetActorFromUsername).not.toHaveBeenCalledWith(
        expect.objectContaining({ domain: 'bsky.brid.gy' })
      )
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({ exactActorIds: [] })
      )
    })

    it('still prefers a local dotted username when the instance suspends bsky.brid.gy', async () => {
      const localActor = { id: 'https://llun.test/users/trail.runner' }
      mockGetDomainBlockForDomain.mockResolvedValue({
        domain: 'bsky.brid.gy',
        severity: 'suspend'
      })
      mockGetActorFromUsername.mockImplementation(async ({ domain }) =>
        domain === 'llun.test' ? localActor : null
      )

      await search('@trail.runner')

      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({ exactActorIds: [localActor.id] })
      )
    })

    it('refreshes a stored bridged actor instead of webfingering it', async () => {
      mockGetActorFromUsername.mockImplementation(async ({ domain }) =>
        domain === 'bsky.brid.gy'
          ? { ...bridgedActor, updatedAt: Date.now() }
          : null
      )

      await search('river.bsky.social')

      expect(mockGetActorFromUsername).toHaveBeenCalledWith({
        username: 'river.bsky.social',
        domain: 'bsky.brid.gy'
      })
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({ exactActorIds: [bridgedActor.id] })
      )
    })
  })

  describe('Bluesky handles through a linked Bluesky account', () => {
    const blueskyId =
      'https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx'
    const search = (q: string) =>
      GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/search?q=${encodeURIComponent(q)}&resolve=true`,
          { headers: { Authorization: 'Bearer read-accounts-token' } }
        ),
        context
      )

    beforeEach(() => {
      mockGetBlueskyAccount.mockResolvedValue({ actorId: oauthActor.id })
      mockResolveBlueskyProfile.mockResolvedValue(blueskyId)
    })

    it.each([
      'river.bsky.social',
      'river.bsky.social@bsky.app',
      'https://bsky.app/profile/river.bsky.social'
    ])('resolves %s natively and skips the bridge', async (q) => {
      const response = await search(q)

      expect(response.status).toBe(200)
      expect(mockGetBlueskyAccount).toHaveBeenCalledWith({
        actorId: oauthActor.id
      })
      expect(mockResolveBlueskyProfile).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ id: oauthActor.id }),
        q
      )
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({ q, exactActorIds: [blueskyId] })
      )
    })

    it('counts AppView resolves against the search resolve limit', async () => {
      resetSearchResolveRateLimitForTests()
      for (let i = 0; i < SEARCH_RESOLVE_LIMIT; i++) {
        checkSearchResolveRateLimit(oauthActor.id)
      }

      const response = await search('river.bsky.social@bsky.app')
      resetSearchResolveRateLimitForTests()

      expect(response.status).toBe(429)
      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
    })

    it('still prefers a local dotted username', async () => {
      const localActor = { id: 'https://llun.test/users/trail.runner' }
      mockGetActorFromUsername.mockImplementation(async ({ domain }) =>
        domain === 'llun.test' ? localActor : null
      )

      await search('trail.runner')

      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({ exactActorIds: [localActor.id] })
      )
    })

    it('keeps the Bridgy Fed path without a linked account', async () => {
      mockGetBlueskyAccount.mockResolvedValue(null)
      mockGetWebfingerSelf.mockResolvedValue(
        'https://bsky.brid.gy/ap/did:plc:abcdefghijklmnopqrstuvwx'
      )

      await search('river.bsky.social')

      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
      expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
        account: 'river.bsky.social@bsky.brid.gy'
      })
    })

    it('keeps the Bridgy Fed path when the server does not allow Bluesky', async () => {
      const bridgedActorId =
        'https://bsky.brid.gy/ap/did:plc:abcdefghijklmnopqrstuvwx'
      mockGetDomainBlockForDomain.mockImplementation(async (domain) =>
        domain === 'bsky.app' ? { domain, severity: 'suspend' } : null
      )
      mockGetWebfingerSelf.mockResolvedValue(bridgedActorId)
      mockRecordActorIfNeeded.mockResolvedValue({
        id: bridgedActorId,
        username: 'river.bsky.social',
        domain: 'bsky.brid.gy'
      })

      const response = await search('river.bsky.social')

      expect(response.status).toBe(200)
      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
      expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
        account: 'river.bsky.social@bsky.brid.gy'
      })
      expect(mockSearchAccountIds).toHaveBeenCalledWith(
        expect.objectContaining({ exactActorIds: [bridgedActorId] })
      )
    })

    it('does not look up a linked account for other queries', async () => {
      await search('alice@remote.test')

      expect(mockGetBlueskyAccount).not.toHaveBeenCalled()
      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
    })
  })
})
