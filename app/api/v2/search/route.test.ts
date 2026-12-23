/** @vitest-size medium */
import { NextRequest } from 'next/server'

import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import { resetRefreshRemoteActorStateForTesting } from '@/lib/services/actors/refreshRemoteActor'

import {
  SEARCH_RESOLVE_LIMIT,
  resetSearchResolveRateLimitForTests
} from './rateLimit'
import { GET } from './route'

const mockSearchAccountIds = vi.fn()
const mockGetMastodonActorsFromIds = vi.fn()
const mockSearchHashtags = vi.fn()
const mockSearchStatusIds = vi.fn()
const mockGetStatusesByIds = vi.fn()
const mockGetDomainBlocksForDomains = vi.fn()
const mockGetActorFromId = vi.fn()
const mockGetActorFromUsername = vi.fn()
const mockIsCurrentActorFollowing = vi.fn()
const mockGetStatus = vi.fn()
const mockGetStatusFromUrl = vi.fn()
const mockStoredToken = vi.fn()
const mockGetServerSession = vi.fn()
const mockGetMastodonStatuses = vi.fn()
const mockCanActorReadStatus = vi.fn()
const mockGetWebfingerSelf = vi.fn()
const mockGetActorPerson = vi.fn()
const mockRecordActorIfNeeded = vi.fn()
const mockGetRemoteStatus = vi.fn()
const mockEphemeralStatusFromNote = vi.fn()
const mockGetReadableStatusForAction = vi.fn()
const mockGetReadableStatusAndFetchedNoteForAction = vi.fn()
const mockGetFederationSigningActor = vi.fn()
const mockLoggerWarn = vi.fn()
const mockGetActorIdByPublicId = vi.fn()
const mockGetStatusIdByPublicId = vi.fn()
const mockGetAllServerSettings = vi.fn()
const mockGetDomainBlockForDomain = vi.fn()
const mockGetDomainAllowForDomain = vi.fn()
const mockGetBlueskyAccount = vi.fn()
const mockGetBlueskyFollow = vi.fn()
const mockResolveBlueskyProfile = vi.fn()

// The dedicated headless federation signer. It is intentionally a different
// actor from `oauthActor` (the requesting viewer) so the signing assertions
// fail if the route regresses to signing remote fetches as the viewer.
const mockInstanceActor = {
  id: 'https://llun.test/users/__instance__'
}

const oauthActor = {
  id: 'https://llun.test/users/searcher',
  username: 'searcher',
  domain: 'llun.test',
  followersUrl: 'https://llun.test/users/searcher/followers',
  inboxUrl: 'https://llun.test/users/searcher/inbox',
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
    twoFactorEnabled: false,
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
    searchHashtags: mockSearchHashtags,
    searchStatusIds: mockSearchStatusIds,
    getStatusesByIds: mockGetStatusesByIds,
    getActorDomainBlocks: async () => [],
    getDomainBlocksForDomains: mockGetDomainBlocksForDomains,
    getActorFromId: mockGetActorFromId,
    getActorFromUsername: mockGetActorFromUsername,
    isCurrentActorFollowing: mockIsCurrentActorFollowing,
    getStatus: mockGetStatus,
    getStatusFromUrl: mockGetStatusFromUrl,
    getActorIdByPublicId: mockGetActorIdByPublicId,
    getStatusIdByPublicId: mockGetStatusIdByPublicId,
    // Read by the served-domain check through the server-settings resolver.
    getAllServerSettings: mockGetAllServerSettings,
    getDomainBlockForDomain: mockGetDomainBlockForDomain,
    getDomainAllowForDomain: mockGetDomainAllowForDomain,
    getBlueskyAccount: mockGetBlueskyAccount,
    getBlueskyFollow: mockGetBlueskyFollow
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

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

vi.mock('@/lib/services/mastodon/getMastodonStatus', () => ({
  getMastodonStatuses: (...args: unknown[]) => mockGetMastodonStatuses(...args)
}))

vi.mock('@/lib/services/statusAccess', () => ({
  canActorReadStatus: (...args: unknown[]) => mockCanActorReadStatus(...args)
}))

vi.mock('@/lib/activities/getWebfingerSelf', () => ({
  getWebfingerSelf: (...args: unknown[]) => mockGetWebfingerSelf(...args)
}))

vi.mock('@/lib/activities/getActorPerson', () => ({
  getActorPerson: (...args: unknown[]) => mockGetActorPerson(...args)
}))

vi.mock('@/lib/activities/getRemoteStatus', () => ({
  getRemoteStatus: (...args: unknown[]) => mockGetRemoteStatus(...args),
  ephemeralStatusFromNote: (...args: unknown[]) =>
    mockEphemeralStatusFromNote(...args)
}))

vi.mock('@/lib/services/statuses/getReadableStatusForAction', () => ({
  getReadableStatusForAction: (...args: unknown[]) =>
    mockGetReadableStatusForAction(...args),
  getReadableStatusAndFetchedNoteForAction: (...args: unknown[]) =>
    mockGetReadableStatusAndFetchedNoteForAction(...args)
}))

vi.mock('@/lib/actions/utils', () => ({
  recordActorIfNeeded: (...args: unknown[]) => mockRecordActorIfNeeded(...args)
}))

vi.mock('@/lib/services/federation/getFederationSigningActor', () => ({
  getFederationSigningActor: (...args: unknown[]) =>
    mockGetFederationSigningActor(...args)
}))

vi.mock('@/lib/utils/logger', () => {
  const logger = {
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    debug: vi.fn(),
    // The route pulls in OAuthGuard, which builds the `oauth` child logger at
    // module load, so the double has to support child loggers too.
    child: () => logger
  }
  return { logger }
})

const context = { params: Promise.resolve({}) }

// getMastodonActorsFromIds emits the row's publicId as `id` and the ActivityPub
// actor id as `uri`, so search-result ordering joins on `uri` — decoding a
// publicId back to an actor id is a database round trip per result. These
// fixture publicIds are deliberately opaque so an `id`-keyed join finds nothing.
const accountPublicId = (actorId: string) =>
  `publicid-${actorId.split('/').at(-1) ?? actorId}`

describe('GET /api/v2/search', () => {
  beforeEach(() => {
    mockGetDomainBlocksForDomains.mockResolvedValue({})
    vi.clearAllMocks()
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
    resetTrustProxyIpHeadersConfigCacheForTests()
    resetSearchResolveRateLimitForTests()
    resetRefreshRemoteActorStateForTesting()
    mockGetAllServerSettings.mockReset()
    mockGetAllServerSettings.mockResolvedValue([])
    mockGetDomainBlockForDomain.mockResolvedValue(null)
    mockGetDomainAllowForDomain.mockResolvedValue(null)
    mockGetBlueskyAccount.mockResolvedValue(null)
    mockGetServerSession.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: oauthActor.id,
      scopes: 'read:search'
    })
    mockGetActorFromId.mockImplementation(({ id }) =>
      Promise.resolve(id === oauthActor.id ? oauthActor : null)
    )
    mockGetActorFromUsername.mockResolvedValue(null)
    mockIsCurrentActorFollowing.mockResolvedValue(true)
    mockSearchAccountIds.mockResolvedValue(['https://remote.test/users/alice'])
    mockGetMastodonActorsFromIds.mockImplementation(({ ids }) =>
      Promise.resolve(
        ids.map((id: string) => ({
          id: accountPublicId(id),
          uri: id,
          username: id.split('/').at(-1) ?? id
        }))
      )
    )
    mockSearchHashtags.mockResolvedValue([
      {
        name: 'trailrunning',
        url: 'https://llun.test/tags/trailrunning',
        history: [],
        postCount: 2,
        lastPostAt: 1
      }
    ])
    mockSearchStatusIds.mockResolvedValue([
      'https://remote.test/users/alice/statuses/1'
    ])
    mockGetStatusesByIds.mockImplementation(({ statusIds }) =>
      Promise.resolve(
        statusIds.map((id: string) => ({
          id,
          actorId: 'https://remote.test/users/alice'
        }))
      )
    )
    mockGetMastodonStatuses.mockImplementation((_database, statuses) =>
      Promise.resolve(
        statuses.map((status: { id: string }) => ({
          id: status.id,
          content: status.id
        }))
      )
    )
    mockGetStatus.mockResolvedValue(null)
    mockGetStatusFromUrl.mockResolvedValue(null)
    mockCanActorReadStatus.mockResolvedValue(true)
    mockGetWebfingerSelf.mockResolvedValue(null)
    mockGetActorPerson.mockResolvedValue(null)
    mockRecordActorIfNeeded.mockResolvedValue(null)
    mockGetRemoteStatus.mockResolvedValue(null)
    // Default to the helper refusing with no note: the route then returns null
    // with no fallback fetch (the helper is the only remote fetch left).
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: null,
      fetchedNote: null
    })
    mockEphemeralStatusFromNote.mockResolvedValue(null)
    mockGetFederationSigningActor.mockResolvedValue(mockInstanceActor)
  })

  it('allows anonymous account and hashtag search but omits statuses and Bluesky accounts', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&limit=3'),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 3,
      offset: 0,
      localDomain: 'llun.test',
      excludeBluesky: true
    })
    expect(mockSearchHashtags).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 3,
      offset: 0,
      excludeUnreviewed: false
    })
    expect(mockSearchStatusIds).not.toHaveBeenCalled()
    expect(data).toEqual({
      accounts: [
        {
          id: accountPublicId('https://remote.test/users/alice'),
          uri: 'https://remote.test/users/alice',
          username: 'alice'
        }
      ],
      statuses: [],
      hashtags: [
        {
          name: 'trailrunning',
          url: 'https://llun.test/tags/trailrunning',
          history: []
        }
      ]
    })
  })

  it('delegates authenticated full search with filters and ignores offset without type', async () => {
    const accountId = encodeURIComponent('https://remote.test/users/alice')
    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=trail&limit=2&offset=1&following=true&account_id=${accountId}&max_id=https%3A%2F%2Fremote.test%2Fusers%2Falice%2Fstatuses%2F9&min_id=https%3A%2F%2Fremote.test%2Fusers%2Falice%2Fstatuses%2F1`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 2,
      offset: 0,
      localDomain: 'llun.test',
      followingActorId: oauthActor.id
    })
    expect(mockSearchHashtags).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 2,
      offset: 0,
      excludeUnreviewed: false
    })
    expect(mockSearchStatusIds).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      parsedQuery: {
        terms: ['trail'],
        phrases: [],
        excluded: [],
        filters: [],
        scope: 'all',
        plainText: 'trail',
        hasOperators: false
      },
      sort: 'latest',
      localDomain: 'llun.test',
      limit: 4,
      offset: 0,
      currentActorId: oauthActor.id,
      currentActorUsername: oauthActor.username,
      currentActorDomain: oauthActor.domain,
      accountId: 'https://remote.test/users/alice',
      maxId: 'https://remote.test/users/alice/statuses/9',
      minId: 'https://remote.test/users/alice/statuses/1'
    })
    expect(mockGetStatusesByIds).toHaveBeenCalledWith({
      statusIds: ['https://remote.test/users/alice/statuses/1'],
      currentActorId: oauthActor.id,
      visibleToActorId: oauthActor.id
    })
    expect(data.statuses).toEqual([
      {
        id: 'https://remote.test/users/alice/statuses/1',
        content: 'https://remote.test/users/alice/statuses/1'
      }
    ])
  })

  it('normalizes status filter identifiers before database search', async () => {
    const accountId = encodeURIComponent(
      'HTTPS://Remote.test/users/alice#owner'
    )
    const maxId = encodeURIComponent(
      'Remote.test:users:alice:statuses:9#section'
    )
    const minId = encodeURIComponent(
      'https://Remote.test/users/alice/statuses/1#section'
    )
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=trail&type=statuses&account_id=${accountId}&max_id=${maxId}&min_id=${minId}`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchStatusIds).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'https://remote.test/users/alice',
        maxId: 'https://remote.test/users/alice/statuses/9',
        minId: 'https://remote.test/users/alice/statuses/1'
      })
    )
  })

  it('resolves account_id/max_id/min_id given in publicId form before database search', async () => {
    const accountPublicId = '0198a000-0000-7000-8000-000000000001'
    const maxPublicId = '0198a000-0000-7000-8000-000000000002'
    const minPublicId = '0198a000-0000-7000-8000-000000000003'
    mockGetActorIdByPublicId.mockImplementation(({ publicId }) =>
      Promise.resolve(
        publicId === accountPublicId ? 'https://remote.test/users/alice' : null
      )
    )
    mockGetStatusIdByPublicId.mockImplementation(({ publicId }) =>
      Promise.resolve(
        publicId === maxPublicId
          ? 'https://remote.test/users/alice/statuses/9'
          : publicId === minPublicId
            ? 'https://remote.test/users/alice/statuses/1'
            : null
      )
    )
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=trail&type=statuses&account_id=${accountPublicId}&max_id=${maxPublicId}&min_id=${minPublicId}`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorIdByPublicId).toHaveBeenCalledWith({
      publicId: accountPublicId
    })
    expect(mockGetStatusIdByPublicId).toHaveBeenCalledWith({
      publicId: maxPublicId
    })
    expect(mockGetStatusIdByPublicId).toHaveBeenCalledWith({
      publicId: minPublicId
    })
    expect(mockSearchStatusIds).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'https://remote.test/users/alice',
        maxId: 'https://remote.test/users/alice/statuses/9',
        minId: 'https://remote.test/users/alice/statuses/1'
      })
    )
  })

  it('requires authentication when offset is provided without an explicit search type', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&limit=3&offset=5'
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(401)
    expect(data).toEqual({ error: 'Unauthorized' })
    expect(mockSearchAccountIds).not.toHaveBeenCalled()
    expect(mockSearchHashtags).not.toHaveBeenCalled()
    expect(mockSearchStatusIds).not.toHaveBeenCalled()
  })

  it('requires authentication for typed offset paging', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&type=hashtags&limit=3&offset=5'
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(401)
    expect(data).toEqual({ error: 'Unauthorized' })
    expect(mockSearchAccountIds).not.toHaveBeenCalled()
    expect(mockSearchHashtags).not.toHaveBeenCalled()
    expect(mockSearchStatusIds).not.toHaveBeenCalled()
  })

  it('requires authentication when offset is explicitly zero', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&type=accounts&limit=3&offset=0'
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(401)
    expect(data).toEqual({ error: 'Unauthorized' })
    expect(mockSearchAccountIds).not.toHaveBeenCalled()
  })

  it('accepts Mastodon-style false boolean query values', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&following=0&exclude_unreviewed=off'
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 20,
      offset: 0,
      localDomain: 'llun.test',
      excludeBluesky: true
    })
    expect(mockSearchHashtags).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 20,
      offset: 0,
      excludeUnreviewed: false
    })
  })

  it('accepts Mastodon-style truthy boolean query values', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&following=2&resolve=',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 20,
      offset: 0,
      localDomain: 'llun.test',
      followingActorId: oauthActor.id
    })
  })

  it('does not require authentication for following when accounts are not requested', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&type=hashtags&following=true'
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).not.toHaveBeenCalled()
    expect(mockSearchHashtags).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 20,
      offset: 0,
      excludeUnreviewed: false
    })
  })

  it('does not require authentication for account_id without status search', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&account_id=https%3A%2F%2Fremote.test%2Fusers%2Falice'
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 20,
      offset: 0,
      localDomain: 'llun.test',
      excludeBluesky: true
    })
    expect(mockSearchHashtags).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 20,
      offset: 0,
      excludeUnreviewed: false
    })
    expect(mockSearchStatusIds).not.toHaveBeenCalled()
    expect(data.statuses).toEqual([])
  })

  it('requires authentication for explicit status search', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&type=statuses'),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(401)
    expect(data).toEqual({ error: 'Unauthorized' })
    expect(mockSearchStatusIds).not.toHaveBeenCalled()
  })

  it('prepends a resolved readable status URL before indexed results', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/resolved'
    const resolvedStatus = {
      id: 'https://remote.test/users/alice/statuses/resolved',
      actorId: 'https://remote.test/users/alice'
    }
    mockGetStatus.mockResolvedValue(resolvedStatus)
    mockSearchStatusIds.mockResolvedValue([
      resolvedStatus.id,
      'https://remote.test/users/alice/statuses/indexed'
    ])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockCanActorReadStatus).toHaveBeenCalledWith({
      database: expect.any(Object),
      status: resolvedStatus,
      currentActor: oauthActor
    })
    expect(mockGetStatusesByIds).toHaveBeenCalledWith({
      statusIds: ['https://remote.test/users/alice/statuses/indexed'],
      currentActorId: oauthActor.id,
      visibleToActorId: oauthActor.id
    })
    expect(mockGetMastodonStatuses).toHaveBeenCalledWith(
      expect.any(Object),
      [
        resolvedStatus,
        {
          id: 'https://remote.test/users/alice/statuses/indexed',
          actorId: 'https://remote.test/users/alice'
        }
      ],
      oauthActor.id
    )
  })

  it('drops a resolved status from an instance-blocked domain, alone or before indexed results', async () => {
    const statusUrl = 'http://blocked.test/users/eve/statuses/resolved'
    const resolvedStatus = {
      id: 'https://blocked.test/users/eve/statuses/resolved',
      type: 'Note',
      actorId: 'https://blocked.test/users/eve'
    }
    mockGetStatus.mockResolvedValue(resolvedStatus)
    mockGetDomainBlocksForDomains.mockResolvedValue({
      'blocked.test': { severity: 'suspend' }
    })
    const request = () =>
      GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=true&format=activities_next`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

    mockSearchStatusIds.mockResolvedValue([])
    const alone = await (await request()).json()
    expect(alone.statuses).toEqual([])

    const indexed = {
      id: 'https://remote.test/users/alice/statuses/indexed',
      type: 'Note',
      actorId: 'https://remote.test/users/alice'
    }
    mockSearchStatusIds.mockResolvedValue([indexed.id])
    mockGetStatusesByIds.mockResolvedValue([indexed])
    const withIndexed = await (await request()).json()
    expect(withIndexed.statuses.map((item: { id: string }) => item.id)).toEqual(
      [indexed.id]
    )
  })

  it('resolves uncached remote status URLs through the store-first helper', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/remote'
    const fetchedNote = { id: statusUrl, type: 'Note' }
    const remoteStatus = {
      id: statusUrl,
      actorId: 'https://remote.test/users/alice'
    }
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: null,
      fetchedNote
    })
    mockEphemeralStatusFromNote.mockResolvedValue(remoteStatus)
    mockRecordActorIfNeeded.mockResolvedValue({
      id: remoteStatus.actorId
    })
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=2`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetReadableStatusAndFetchedNoteForAction).toHaveBeenCalledWith({
      database: expect.any(Object),
      statusId: statusUrl,
      currentActor: oauthActor
    })
    // The note the helper fetched is converted locally, signed by the
    // instance actor — there is no second fetch of the same URL.
    expect(mockEphemeralStatusFromNote).toHaveBeenCalledWith({
      note: fetchedNote,
      signingActor: mockInstanceActor
    })
    expect(mockGetRemoteStatus).not.toHaveBeenCalled()
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: remoteStatus.actorId,
      database: expect.any(Object),
      signingActor: mockInstanceActor
    })
    expect(mockGetMastodonStatuses).toHaveBeenCalledWith(
      expect.any(Object),
      [remoteStatus],
      oauthActor.id
    )
    expect(data.statuses).toEqual([{ id: statusUrl, content: statusUrl }])
  })

  it('resolves remote statuses unsigned and warns when the signing actor cannot be resolved', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/remote'
    const fetchedNote = { id: statusUrl, type: 'Note' }
    const remoteStatus = {
      id: statusUrl,
      actorId: 'https://remote.test/users/alice'
    }
    mockGetFederationSigningActor.mockRejectedValue(new Error('database down'))
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: null,
      fetchedNote
    })
    mockEphemeralStatusFromNote.mockResolvedValue(remoteStatus)
    mockRecordActorIfNeeded.mockResolvedValue({ id: remoteStatus.actorId })
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=2`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    // `toHaveBeenCalledWith` treats an omitted key and an explicit `undefined`
    // as equal, so assert the signer directly to prove the fetch is unsigned.
    expect(mockEphemeralStatusFromNote.mock.calls[0][0].signingActor).toBe(
      undefined
    )
    expect(mockRecordActorIfNeeded.mock.calls[0][0].signingActor).toBe(
      undefined
    )
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          'Failed to resolve federation signing actor'
        )
      })
    )
  })

  it('resolves remote statuses unsigned without warning when no signing actor exists', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/remote'
    const fetchedNote = { id: statusUrl, type: 'Note' }
    const remoteStatus = {
      id: statusUrl,
      actorId: 'https://remote.test/users/alice'
    }
    mockGetFederationSigningActor.mockResolvedValue(undefined)
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: null,
      fetchedNote
    })
    mockEphemeralStatusFromNote.mockResolvedValue(remoteStatus)
    mockRecordActorIfNeeded.mockResolvedValue({ id: remoteStatus.actorId })
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=2`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockEphemeralStatusFromNote.mock.calls[0][0].signingActor).toBe(
      undefined
    )
    expect(mockRecordActorIfNeeded.mock.calls[0][0].signingActor).toBe(
      undefined
    )
    expect(mockLoggerWarn).not.toHaveBeenCalled()
  })

  it('omits resolved remote statuses when actor recording fails', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/remote'
    const fetchedNote = { id: statusUrl, type: 'Note' }
    const remoteStatus = {
      id: statusUrl,
      actorId: 'https://remote.test/users/alice'
    }
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: null,
      fetchedNote
    })
    mockEphemeralStatusFromNote.mockResolvedValue(remoteStatus)
    mockRecordActorIfNeeded.mockRejectedValue(new Error('blocked'))
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=2`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockCanActorReadStatus).not.toHaveBeenCalled()
    expect(mockGetMastodonStatuses).not.toHaveBeenCalled()
    expect(data.statuses).toEqual([])
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Failed to record remote actor',
        actorId: remoteStatus.actorId
      })
    )
  })

  it('stores an unseen remote public status on resolve and returns it with its stored id', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/unseen'
    const storedStatus = {
      id: 'https://remote.test/users/alice/statuses/stored',
      actorId: 'https://remote.test/users/alice'
    }
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: storedStatus,
      fetchedNote: null
    })
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetReadableStatusAndFetchedNoteForAction).toHaveBeenCalledWith({
      database: expect.any(Object),
      statusId: statusUrl,
      currentActor: oauthActor
    })
    // The stored path must not fall through to the ephemeral conversion or
    // record the actor again — storing the note already recorded its author.
    expect(mockEphemeralStatusFromNote).not.toHaveBeenCalled()
    expect(mockGetRemoteStatus).not.toHaveBeenCalled()
    expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
    expect(data.statuses).toEqual([
      { id: storedStatus.id, content: storedStatus.id }
    ])
  })

  it('stores a permalink query under the note id and returns the stored row', async () => {
    const permalink = 'https://remote.test/@alice/7'
    const noteId = 'https://remote.test/users/alice/statuses/7'
    const storedStatus = {
      id: noteId,
      url: permalink,
      actorId: 'https://remote.test/users/alice'
    }
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: storedStatus,
      fetchedNote: null
    })
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(permalink)}&type=statuses&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    // The viewer searched for the permalink; the helper's same-origin alias
    // fallback re-reads by note.id, so the route passes the permalink through
    // and gets the row stored under the note id back.
    expect(mockGetReadableStatusAndFetchedNoteForAction).toHaveBeenCalledWith(
      expect.objectContaining({ statusId: permalink })
    )
    expect(mockGetRemoteStatus).not.toHaveBeenCalled()
    expect(data.statuses).toEqual([{ id: noteId, content: noteId }])
  })

  it('builds the ephemeral status from the fetched note when storing it failed, with no second fetch', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/unlisted'
    const fetchedNote = { id: statusUrl, type: 'Note' }
    const remoteStatus = {
      id: statusUrl,
      actorId: 'https://remote.test/users/alice'
    }
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: null,
      fetchedNote
    })
    mockEphemeralStatusFromNote.mockResolvedValue(remoteStatus)
    mockRecordActorIfNeeded.mockResolvedValue({ id: remoteStatus.actorId })
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockEphemeralStatusFromNote).toHaveBeenCalledWith({
      note: fetchedNote,
      signingActor: mockInstanceActor
    })
    expect(mockGetRemoteStatus).not.toHaveBeenCalled()
    expect(data.statuses).toEqual([{ id: statusUrl, content: statusUrl }])
  })

  it('returns empty without a fallback fetch when the helper refuses with no note', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/gone'
    mockGetReadableStatusAndFetchedNoteForAction.mockResolvedValue({
      status: null,
      fetchedNote: null
    })
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.statuses).toEqual([])
    // A dead or refusing remote means exactly one fetch attempt (inside the
    // helper): no second getRemoteStatus round trip, no ephemeral conversion.
    expect(mockGetRemoteStatus).not.toHaveBeenCalled()
    expect(mockEphemeralStatusFromNote).not.toHaveBeenCalled()
    expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
    expect(mockGetMastodonStatuses).not.toHaveBeenCalled()
  })

  it('omits a locally stored status the viewer cannot read', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/hidden'
    const localStatus = {
      id: 'https://remote.test/users/alice/statuses/hidden',
      actorId: 'https://remote.test/users/alice'
    }
    mockGetStatus.mockResolvedValue(localStatus)
    mockCanActorReadStatus.mockResolvedValue(false)
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetReadableStatusAndFetchedNoteForAction).not.toHaveBeenCalled()
    expect(mockEphemeralStatusFromNote).not.toHaveBeenCalled()
    expect(mockGetRemoteStatus).not.toHaveBeenCalled()
    expect(data.statuses).toEqual([])
  })

  it('keeps an already stored status on the local path without fetching', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/local'
    const localStatus = {
      id: 'https://remote.test/users/alice/statuses/local',
      actorId: 'https://remote.test/users/alice'
    }
    mockGetStatus.mockResolvedValue(localStatus)
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetReadableStatusAndFetchedNoteForAction).not.toHaveBeenCalled()
    expect(mockGetRemoteStatus).not.toHaveBeenCalled()
    expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
    expect(data.statuses).toEqual([
      { id: localStatus.id, content: localStatus.id }
    ])
  })

  it('preserves indexed status order after hydrating statuses', async () => {
    const firstId = 'https://remote.test/users/alice/statuses/1'
    const secondId = 'https://remote.test/users/alice/statuses/2'
    mockSearchStatusIds.mockResolvedValue([firstId, secondId])
    mockGetStatusesByIds.mockResolvedValue([
      {
        id: secondId,
        url: 'https://remote.test/@alice/2',
        actorId: 'https://remote.test/users/alice'
      },
      {
        id: 'https://remote.test/users/alice/statuses/url-only',
        url: firstId,
        actorId: 'https://remote.test/users/alice'
      }
    ])

    const response = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&type=statuses', {
        headers: { Authorization: 'Bearer read-search-token' }
      }),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetMastodonStatuses).toHaveBeenCalledWith(
      expect.any(Object),
      [
        {
          id: 'https://remote.test/users/alice/statuses/url-only',
          url: firstId,
          actorId: 'https://remote.test/users/alice'
        },
        {
          id: secondId,
          url: 'https://remote.test/@alice/2',
          actorId: 'https://remote.test/users/alice'
        }
      ],
      oauthActor.id
    )
  })

  it('drops a public-only result from an instance-blocked domain after hydration', async () => {
    const blockedId = 'https://blocked.test/users/eve/statuses/1'
    const keptId = 'https://remote.test/users/alice/statuses/2'
    mockSearchStatusIds.mockResolvedValue([blockedId, keptId])
    mockGetStatusesByIds.mockResolvedValue([
      {
        id: blockedId,
        type: 'Note',
        actorId: 'https://blocked.test/users/eve'
      },
      { id: keptId, type: 'Note', actorId: 'https://remote.test/users/alice' }
    ])
    mockGetDomainBlocksForDomains.mockResolvedValue({
      'blocked.test': { severity: 'suspend' }
    })

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&type=statuses&format=activities_next',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.statuses.map((item: { id: string }) => item.id)).toEqual([
      keptId
    ])
  })

  it('over-fetches indexed statuses before post-hydration filtering', async () => {
    const firstId = 'https://remote.test/users/alice/statuses/1'
    const secondId = 'https://remote.test/users/alice/statuses/2'
    const thirdId = 'https://remote.test/users/alice/statuses/3'
    mockSearchStatusIds.mockResolvedValue([firstId, secondId, thirdId])
    mockGetStatusesByIds.mockResolvedValue([
      {
        id: secondId,
        actorId: 'https://remote.test/users/alice'
      },
      {
        id: thirdId,
        actorId: 'https://remote.test/users/alice'
      }
    ])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&type=statuses&limit=2',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchStatusIds).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 4
      })
    )
    expect(mockGetStatusesByIds).toHaveBeenCalledWith({
      statusIds: [firstId, secondId, thirdId],
      currentActorId: oauthActor.id,
      visibleToActorId: oauthActor.id
    })
    expect(mockGetMastodonStatuses).toHaveBeenCalledWith(
      expect.any(Object),
      [
        {
          id: secondId,
          actorId: 'https://remote.test/users/alice'
        },
        {
          id: thirdId,
          actorId: 'https://remote.test/users/alice'
        }
      ],
      oauthActor.id
    )
  })

  it('skips Mastodon status hydration when no domain statuses are found', async () => {
    mockSearchStatusIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&type=statuses', {
        headers: { Authorization: 'Bearer read-search-token' }
      }),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.statuses).toEqual([])
    expect(mockGetStatusesByIds).not.toHaveBeenCalled()
    expect(mockGetMastodonStatuses).not.toHaveBeenCalled()
  })

  it('resolves account URLs only on the first page and preserves hydration order', async () => {
    const accountUrl = 'http://remote.test/users/resolved'
    mockGetActorFromId.mockImplementation(({ id }) =>
      Promise.resolve(
        id === oauthActor.id
          ? oauthActor
          : id === accountUrl
            ? { id: 'https://remote.test/users/resolved' }
            : null
      )
    )
    mockSearchAccountIds.mockResolvedValue([
      'https://remote.test/users/indexed'
    ])
    mockGetMastodonActorsFromIds.mockResolvedValue([
      {
        id: accountPublicId('https://remote.test/users/indexed'),
        uri: 'https://remote.test/users/indexed',
        url: 'https://remote.test/@indexed',
        username: 'indexed'
      },
      {
        id: accountPublicId('https://remote.test/users/resolved'),
        uri: 'https://remote.test/users/resolved',
        url: accountUrl,
        username: 'resolved'
      }
    ])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [
        'https://remote.test/users/resolved',
        'https://remote.test/users/indexed'
      ]
    })
    expect(data.accounts).toEqual([
      {
        id: accountPublicId('https://remote.test/users/resolved'),
        uri: 'https://remote.test/users/resolved',
        url: accountUrl,
        username: 'resolved',
        acct: 'resolved@remote.test'
      },
      {
        id: accountPublicId('https://remote.test/users/indexed'),
        uri: 'https://remote.test/users/indexed',
        url: 'https://remote.test/@indexed',
        username: 'indexed',
        acct: 'indexed@remote.test'
      }
    ])
  })

  it('resolves uncached account URLs', async () => {
    const accountUrl = 'http://remote.test/users/remote-resolved'
    const canonicalActorId = 'https://remote.test/users/remote-resolved'
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorPerson.mockResolvedValue({
      id: canonicalActorId
    })
    mockRecordActorIfNeeded.mockResolvedValue({
      id: canonicalActorId
    })
    mockGetMastodonActorsFromIds.mockResolvedValue([
      {
        id: accountPublicId(canonicalActorId),
        uri: canonicalActorId,
        url: accountUrl,
        username: 'remote-resolved'
      }
    ])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=on`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    // Canonicalizing and recording a remote actor are server-to-server fetches
    // signed by the instance actor, not the viewer.
    expect(mockGetActorPerson).toHaveBeenCalledWith({
      actorId: accountUrl,
      signingActor: mockInstanceActor
    })
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: canonicalActorId,
      database: expect.any(Object),
      signingActor: mockInstanceActor
    })
    expect(data.accounts).toEqual([
      {
        id: accountPublicId(canonicalActorId),
        uri: canonicalActorId,
        url: accountUrl,
        username: 'remote-resolved',
        acct: 'remote-resolved@remote.test'
      }
    ])
  })

  // The odd spellings are fetched from blocked.test by the URL parser, so the
  // policy check must read that host too, not `https`.
  it.each([
    'https://blocked.test/users/remote-resolved',
    'https:/blocked.test/users/remote-resolved',
    'https:\\\\blocked.test/users/remote-resolved',
    'ht\ttps://blocked.test/users/remote-resolved'
  ])(
    'does not fetch the uncached account URL %j on a suspended host',
    async (accountUrl) => {
      mockSearchAccountIds.mockResolvedValue([])
      mockGetDomainBlockForDomain.mockImplementation(async (domain: string) =>
        domain === 'blocked.test' ? { domain, severity: 'suspend' } : null
      )

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=true`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(mockGetDomainBlockForDomain).toHaveBeenCalledWith('blocked.test')
      expect(mockGetActorPerson).not.toHaveBeenCalled()
      expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
      expect(data.accounts).toEqual([])
    }
  )

  it('does not fetch an uncached account URL on a host allowlist mode leaves out', async () => {
    const accountUrl = 'https://unlisted.test/users/remote-resolved'
    mockSearchAccountIds.mockResolvedValue([])
    mockGetAllServerSettings.mockResolvedValue([
      { key: 'federation.mode', value: 'allowlist' },
      { key: 'federation.allowActorDomains', value: ['llun.test'] }
    ])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetActorPerson).not.toHaveBeenCalled()
    expect(data.accounts).toEqual([])
  })

  it('canonicalizes Mastodon account profile URLs before recording actors', async () => {
    const accountUrl = 'https://remote.test/@remote-resolved'
    const canonicalActorId = 'https://remote.test/users/remote-resolved'
    mockSearchAccountIds.mockResolvedValue([])
    mockGetWebfingerSelf.mockResolvedValue(canonicalActorId)
    mockRecordActorIfNeeded.mockResolvedValue({
      id: canonicalActorId
    })
    mockGetMastodonActorsFromIds.mockResolvedValue([
      {
        id: accountPublicId(canonicalActorId),
        uri: canonicalActorId,
        url: accountUrl,
        username: 'remote-resolved'
      }
    ])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=on`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
      account: 'remote-resolved@remote.test'
    })
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: canonicalActorId,
      database: expect.any(Object),
      signingActor: mockInstanceActor
    })
    expect(data.accounts).toEqual([
      {
        id: accountPublicId(canonicalActorId),
        uri: canonicalActorId,
        url: accountUrl,
        username: 'remote-resolved',
        acct: 'remote-resolved@remote.test'
      }
    ])
  })

  it('refreshes existing canonical actors for Mastodon account profile URLs instead of re-recording them', async () => {
    const accountUrl = 'https://remote.test/@remote-resolved'
    const canonicalActorId = 'https://remote.test/users/remote-resolved'
    mockSearchAccountIds.mockResolvedValue([])
    mockGetWebfingerSelf.mockResolvedValue(canonicalActorId)
    mockGetActorFromId.mockImplementation(({ id }) =>
      Promise.resolve(
        id === oauthActor.id
          ? oauthActor
          : id === canonicalActorId
            ? { id: canonicalActorId, account: null, privateKey: '' }
            : null
      )
    )
    mockRecordActorIfNeeded.mockResolvedValue({
      id: canonicalActorId,
      account: null,
      privateKey: ''
    })
    mockGetMastodonActorsFromIds.mockResolvedValue([
      {
        id: accountPublicId(canonicalActorId),
        uri: canonicalActorId,
        url: accountUrl,
        username: 'remote-resolved'
      }
    ])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=on`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    // The stored remote actor is refreshed (stale profile + counter sync)
    // before serialization, signed by the instance actor.
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: canonicalActorId,
      database: expect.any(Object),
      signingActor: mockInstanceActor
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [canonicalActorId]
    })
  })

  it('omits resolved accounts when actor recording fails', async () => {
    const accountUrl = 'https://remote.test/@blocked'
    const canonicalActorId = 'https://remote.test/users/blocked'
    mockSearchAccountIds.mockResolvedValue([])
    mockGetWebfingerSelf.mockResolvedValue(canonicalActorId)
    mockRecordActorIfNeeded.mockRejectedValue(new Error('blocked'))

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=on`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: []
    })
    expect(data.accounts).toEqual([])
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Failed to record remote actor',
        actorId: canonicalActorId
      })
    )
  })

  it('applies the following filter before including resolved accounts', async () => {
    const accountUrl = 'http://remote.test/users/resolved'
    mockGetActorFromId.mockImplementation(({ id }) =>
      Promise.resolve(
        id === oauthActor.id
          ? oauthActor
          : id === accountUrl
            ? { id: 'https://remote.test/users/resolved' }
            : null
      )
    )
    mockIsCurrentActorFollowing.mockResolvedValue(false)
    mockSearchAccountIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=true&following=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockIsCurrentActorFollowing).toHaveBeenCalledWith({
      currentActorId: oauthActor.id,
      followingActorId: 'https://remote.test/users/resolved'
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: []
    })
    expect(data.accounts).toEqual([])
  })

  it('counts the searcher as followed when resolving their own URL', async () => {
    // Mastodon's following filter includes the searcher; the indexed search
    // already does (applyFollowingFilter), and the URL-resolve path agrees.
    mockIsCurrentActorFollowing.mockResolvedValue(false)
    mockSearchAccountIds.mockResolvedValue([])

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(oauthActor.id)}&type=accounts&resolve=true&following=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(mockIsCurrentActorFollowing).not.toHaveBeenCalled()
    expect(
      data.accounts.map((account: { uri: string }) => account.uri)
    ).toEqual([oauthActor.id])
  })

  it('resolves remote account handles with WebFinger', async () => {
    mockSearchAccountIds.mockResolvedValue([])
    mockGetWebfingerSelf.mockResolvedValue('https://remote.test/users/charlie')
    mockRecordActorIfNeeded.mockResolvedValue({
      id: 'https://remote.test/users/charlie'
    })

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=%40Charlie%40Remote.test&type=accounts&resolve=true',
        { headers: { Authorization: 'Bearer read-search-token' } }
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
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: 'https://remote.test/users/charlie',
      database: expect.any(Object),
      signingActor: mockInstanceActor
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: ['https://remote.test/users/charlie']
    })
  })

  it('refreshes known remote account handles instead of webfingering them', async () => {
    const storedActor = {
      id: 'https://remote.test/users/charlie',
      account: null,
      privateKey: ''
    }
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorFromUsername.mockResolvedValue(storedActor)
    mockRecordActorIfNeeded.mockResolvedValue(storedActor)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=charlie%40remote.test&type=accounts&resolve=true',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    // The stored remote actor is refreshed (stale profile + counter sync)
    // before serialization, signed by the instance actor.
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: storedActor.id,
      database: expect.any(Object),
      signingActor: mockInstanceActor
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [storedActor.id]
    })
  })

  it('still returns a stored account when its refresh fails during URL resolution', async () => {
    const actorId = 'https://remote.test/users/stored-behind-dead-remote'
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorFromId.mockImplementation(({ id }) =>
      Promise.resolve(
        id === oauthActor.id
          ? oauthActor
          : id === actorId
            ? { id: actorId, account: null, privateKey: '' }
            : null
      )
    )
    mockRecordActorIfNeeded.mockRejectedValue(new Error('remote down'))

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(actorId)}&type=accounts&resolve=true`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    // The refresh runs for a directly-stored actor id, signed by the
    // instance actor — and its failure falls back to the stored actor
    // instead of dropping the account from the results.
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId,
      database: expect.any(Object),
      signingActor: mockInstanceActor
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [actorId]
    })
  })

  it('does not refresh stored local actors resolved by handle', async () => {
    const localActor = {
      id: 'https://llun.test/users/charlie',
      account: { id: 'account-id' },
      privateKey: 'private-key'
    }
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorFromUsername.mockResolvedValue(localActor)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=charlie%40llun.test&type=accounts&resolve=true',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [localActor.id]
    })
  })

  it('resolves bare username queries against the request accessDomain', async () => {
    const localActor = {
      id: 'https://alias.llun.test/users/runner',
      account: { id: 'account-id' },
      privateKey: 'private-key'
    }
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorFromUsername.mockResolvedValue(localActor)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=runner&type=accounts&resolve=true',
        {
          headers: {
            Authorization: 'Bearer read-search-token',
            'x-forwarded-host': 'alias.llun.test'
          }
        }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'runner',
      domain: 'alias.llun.test'
    })
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'runner',
      limit: 20,
      offset: 0,
      localDomain: 'alias.llun.test'
    })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: [localActor.id]
    })
  })

  it('does not webfinger an unknown handle on a trusted local domain', async () => {
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorFromUsername.mockResolvedValue(null)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=unknown%40alias.llun.test&type=accounts&resolve=true',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'unknown',
      domain: 'alias.llun.test'
    })
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  // `federation.allowActorDomains` is not "our domains": in allowlist mode
  // the admin form lists remote servers there, so an unknown handle on one is
  // still resolved remotely.
  it('webfingers an unknown handle on a remote server in allowActorDomains', async () => {
    mockGetAllServerSettings.mockResolvedValue([
      {
        key: 'federation.allowActorDomains',
        value: ['llun.test', 'Mastodon.Example']
      }
    ])
    mockSearchAccountIds.mockResolvedValue([])
    mockGetActorFromUsername.mockResolvedValue(null)
    mockGetWebfingerSelf.mockResolvedValue(null)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=unknown%40mastodon.example&type=accounts&resolve=true',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
      account: 'unknown@mastodon.example'
    })
  })

  it('does not resolve account URLs after the first page', async () => {
    const accountUrl = 'http://remote.test/users/resolved'

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(accountUrl)}&type=accounts&resolve=true&offset=1`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromId).toHaveBeenCalledTimes(1)
    expect(mockGetActorFromId).toHaveBeenCalledWith({ id: oauthActor.id })
    expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
      signedIn: true,
      ids: ['https://remote.test/users/alice']
    })
  })

  it('does not resolve status URLs after the first page', async () => {
    const statusUrl = 'http://remote.test/users/alice/statuses/resolved'

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v2/search?q=${encodeURIComponent(statusUrl)}&type=statuses&resolve=true&offset=1`,
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )

    expect(response.status).toBe(200)
    expect(mockGetStatus).not.toHaveBeenCalled()
    expect(mockGetStatusFromUrl).not.toHaveBeenCalled()
    expect(mockGetReadableStatusAndFetchedNoteForAction).not.toHaveBeenCalled()
    expect(mockGetRemoteStatus).not.toHaveBeenCalled()
    expect(mockGetStatusesByIds).toHaveBeenCalledWith({
      statusIds: ['https://remote.test/users/alice/statuses/1'],
      currentActorId: oauthActor.id,
      visibleToActorId: oauthActor.id
    })
  })

  it('skips malformed hashtag rows', async () => {
    mockSearchHashtags.mockResolvedValue([
      {
        name: 'trailrunning',
        url: 'https://llun.test/tags/trailrunning',
        history: []
      },
      {
        name: 'broken',
        history: []
      }
    ])

    const response = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&type=hashtags'),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.hashtags).toEqual([
      {
        name: 'trailrunning',
        url: 'https://llun.test/tags/trailrunning',
        history: []
      }
    ])
  })

  it('returns domain statuses when activities_next format is requested', async () => {
    const domainStatus = {
      id: 'https://remote.test/users/alice/statuses/domain',
      actorId: 'https://remote.test/users/alice'
    }
    mockSearchStatusIds.mockResolvedValue([domainStatus.id])
    mockGetStatusesByIds.mockResolvedValue([domainStatus])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&type=statuses&format=activities_next',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    // The web format carries the server-rendered `sanitizedHtml`.
    expect(data.statuses).toEqual([
      expect.objectContaining({
        ...domainStatus,
        sanitizedHtml: expect.any(String)
      })
    ])
    expect(mockGetMastodonStatuses).not.toHaveBeenCalled()
  })

  it('ignores unknown format values and returns default Mastodon statuses', async () => {
    const domainStatus = {
      id: 'https://remote.test/users/alice/statuses/mastodon',
      actorId: 'https://remote.test/users/alice'
    }
    mockSearchStatusIds.mockResolvedValue([domainStatus.id])
    mockGetStatusesByIds.mockResolvedValue([domainStatus])

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v2/search?q=trail&type=statuses&format=mastodon',
        { headers: { Authorization: 'Bearer read-search-token' } }
      ),
      context
    )
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.statuses).toEqual([
      {
        id: domainStatus.id,
        content: domainStatus.id
      }
    ])
    expect(mockGetMastodonStatuses).toHaveBeenCalledWith(
      expect.any(Object),
      [domainStatus],
      oauthActor.id
    )
  })

  it('clamps an over-range limit to the maximum instead of rejecting', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&limit=100'),
      context
    )

    expect(response.status).toBe(200)
    expect(mockSearchAccountIds).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 40,
      offset: 0,
      localDomain: 'llun.test',
      excludeBluesky: true
    })
    expect(mockSearchHashtags).toHaveBeenCalledWith({
      scope: null,
      q: 'trail',
      limit: 40,
      offset: 0,
      excludeUnreviewed: false
    })
  })

  it('rejects an invalid search type with a bad request', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&type=bogus'),
      context
    )

    expect(response.status).toBe(400)
    expect(mockSearchAccountIds).not.toHaveBeenCalled()
    expect(mockSearchHashtags).not.toHaveBeenCalled()
    expect(mockSearchStatusIds).not.toHaveBeenCalled()
  })

  it('rejects an over-long query with 400 before searching', async () => {
    const response = await GET(
      new NextRequest(`https://llun.test/api/v2/search?q=${'a'.repeat(1025)}`),
      context
    )

    expect(response.status).toBe(400)
    expect(mockSearchAccountIds).not.toHaveBeenCalled()
    expect(mockSearchHashtags).not.toHaveBeenCalled()
  })

  it('rate-limits resolve=true per authenticated actor while leaving other actors and plain search unaffected', async () => {
    const secondActor = {
      ...oauthActor,
      id: 'https://llun.test/users/second-searcher',
      username: 'second-searcher'
    }
    mockGetActorFromId.mockImplementation(({ id }) => {
      if (id === oauthActor.id) return Promise.resolve(oauthActor)
      if (id === secondActor.id) return Promise.resolve(secondActor)
      return Promise.resolve(null)
    })

    for (let i = 0; i < SEARCH_RESOLVE_LIMIT; i += 1) {
      const allowed = await GET(
        new NextRequest(
          'https://llun.test/api/v2/search?q=trail&resolve=true',
          { headers: { authorization: 'Bearer valid-token' } }
        ),
        context
      )
      expect(allowed.status).toBe(200)
    }

    const limited = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&resolve=true', {
        headers: {
          authorization: 'Bearer valid-token',
          origin: 'https://client.example'
        }
      }),
      context
    )
    expect(limited.status).toBe(429)
    expect(await limited.json()).toEqual({ error: 'Too many requests' })
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(limited.headers.get('access-control-allow-origin')).toBe(
      'https://client.example'
    )

    // Plain searches (no resolve=true) stay unaffected for the same actor.
    const plain = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail', {
        headers: { authorization: 'Bearer valid-token' }
      }),
      context
    )
    expect(plain.status).toBe(200)

    // Another authenticated actor gets its own bucket.
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: secondActor.id,
      scopes: 'read:search'
    })
    const otherActor = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&resolve=true', {
        headers: { authorization: 'Bearer second-token' }
      }),
      context
    )
    expect(otherActor.status).toBe(200)
  })

  it('answers 401 for unauthenticated resolve=true requests without consuming rate-limit quota', async () => {
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    resetTrustProxyIpHeadersConfigCacheForTests()

    for (let i = 0; i < SEARCH_RESOLVE_LIMIT + 5; i += 1) {
      const unauth = await GET(
        new NextRequest(
          'https://llun.test/api/v2/search?q=trail&resolve=true',
          { headers: { 'x-forwarded-for': '198.51.100.30' } }
        ),
        context
      )
      expect(unauth.status).toBe(401)
    }

    for (let i = 0; i < SEARCH_RESOLVE_LIMIT; i += 1) {
      const allowed = await GET(
        new NextRequest(
          'https://llun.test/api/v2/search?q=trail&resolve=true',
          {
            headers: {
              authorization: 'Bearer valid-token',
              'x-forwarded-for': '198.51.100.30'
            }
          }
        ),
        context
      )
      expect(allowed.status).toBe(200)
    }

    const limited = await GET(
      new NextRequest('https://llun.test/api/v2/search?q=trail&resolve=true', {
        headers: {
          authorization: 'Bearer valid-token',
          'x-forwarded-for': '198.51.100.30'
        }
      }),
      context
    )
    expect(limited.status).toBe(429)
  })

  describe('Bluesky handles through Bridgy Fed', () => {
    const bridgedActorId =
      'https://bsky.brid.gy/ap/did:plc:abcdefghijklmnopqrstuvwx'
    const searchAccounts = (q: string, headers: Record<string, string> = {}) =>
      GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent(q)}&type=accounts&resolve=true`,
          {
            headers: { Authorization: 'Bearer read-search-token', ...headers }
          }
        ),
        context
      )

    it.each([
      'river.bsky.social',
      '@River.bsky.social',
      'https://bsky.app/profile/river.bsky.social'
    ])(
      'webfingers %s at the bridge and puts it before the indexed results',
      async (q) => {
        mockGetWebfingerSelf.mockResolvedValue(bridgedActorId)
        mockRecordActorIfNeeded.mockResolvedValue({ id: bridgedActorId })

        const response = await searchAccounts(q)

        expect(response.status).toBe(200)
        expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
          account: 'river.bsky.social@bsky.brid.gy'
        })
        expect(mockGetActorPerson).not.toHaveBeenCalled()
        expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
          actorId: bridgedActorId,
          database: expect.any(Object),
          signingActor: mockInstanceActor
        })
        expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
          signedIn: true,
          ids: [bridgedActorId, 'https://remote.test/users/alice']
        })
      }
    )

    it('resolves a bsky.app link with a DID through the bridged actor id', async () => {
      mockGetActorPerson.mockResolvedValue({ id: bridgedActorId })
      mockRecordActorIfNeeded.mockResolvedValue({ id: bridgedActorId })

      await searchAccounts(
        'https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx'
      )

      expect(mockGetActorPerson).toHaveBeenCalledTimes(1)
      expect(mockGetActorPerson).toHaveBeenCalledWith({
        actorId: bridgedActorId,
        signingActor: mockInstanceActor
      })
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: [bridgedActorId, 'https://remote.test/users/alice']
      })
    })

    it.each(['trail.runner', '@trail.runner'])(
      'prefers a local dotted username for %s and never asks the bridge',
      async (q) => {
        const localActor = {
          id: 'https://llun.test/users/trail.runner',
          account: { id: 'account-id' },
          privateKey: 'private-key'
        }
        mockSearchAccountIds.mockResolvedValue([])
        mockGetActorFromUsername.mockResolvedValue(localActor)

        await searchAccounts(q)

        expect(mockGetActorFromUsername).toHaveBeenCalledTimes(1)
        expect(mockGetActorFromUsername).toHaveBeenCalledWith({
          username: 'trail.runner',
          domain: 'llun.test'
        })
        expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
        expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
          signedIn: true,
          ids: [localActor.id]
        })
      }
    )

    it('degrades to the indexed results when the account is not bridged', async () => {
      mockGetWebfingerSelf.mockResolvedValue(null)

      const response = await searchAccounts('quiet.example.com')

      expect(response.status).toBe(200)
      expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
        account: 'quiet.example.com@bsky.brid.gy'
      })
      expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: ['https://remote.test/users/alice']
      })
    })

    it('does not contact the bridge when the instance suspends bsky.brid.gy', async () => {
      mockGetDomainBlockForDomain.mockResolvedValue({
        domain: 'bsky.brid.gy',
        severity: 'suspend'
      })

      const response = await searchAccounts(
        'https://bsky.app/profile/river.bsky.social'
      )

      expect(response.status).toBe(200)
      expect(mockGetDomainBlockForDomain).toHaveBeenCalledWith('bsky.brid.gy')
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockGetActorPerson).not.toHaveBeenCalled()
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: ['https://remote.test/users/alice']
      })
    })

    it('does not resolve a Bluesky handle without resolve=true', async () => {
      await GET(
        new NextRequest(
          'https://llun.test/api/v2/search?q=river.bsky.social&type=accounts',
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockGetDomainBlockForDomain).not.toHaveBeenCalled()
    })
  })

  describe('search operators', () => {
    it('searches accounts and hashtags with plain words while passing parsedQuery to status search', async () => {
      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent('from:me cats')}`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(mockSearchAccountIds).toHaveBeenCalledWith({
        scope: null,
        q: 'cats',
        limit: 20,
        offset: 0,
        localDomain: 'llun.test'
      })
      expect(mockSearchHashtags).toHaveBeenCalledWith({
        scope: null,
        q: 'cats',
        limit: 20,
        offset: 0,
        excludeUnreviewed: false
      })
      expect(mockSearchStatusIds).toHaveBeenCalledWith(
        expect.objectContaining({
          q: 'from:me cats',
          localDomain: 'llun.test',
          parsedQuery: {
            terms: ['cats'],
            phrases: [],
            excluded: [],
            filters: [{ type: 'from', value: { kind: 'me' }, negated: false }],
            scope: 'all',
            plainText: 'cats',
            hasOperators: true
          }
        })
      )
      expect(data.accounts).toHaveLength(1)
      expect(data.hashtags).toHaveLength(1)
      expect(data.statuses).toHaveLength(1)
    })

    it('skips account and hashtag search when a query has only operators', async () => {
      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent('from:me has:media')}`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(mockSearchAccountIds).not.toHaveBeenCalled()
      expect(mockSearchHashtags).not.toHaveBeenCalled()
      expect(mockSearchStatusIds).toHaveBeenCalledWith(
        expect.objectContaining({
          q: 'from:me has:media',
          localDomain: 'llun.test',
          parsedQuery: expect.objectContaining({
            terms: [],
            plainText: '',
            hasOperators: true,
            filters: [
              { type: 'from', value: { kind: 'me' }, negated: false },
              { type: 'has', value: 'media', negated: false }
            ]
          })
        })
      )
      expect(data.accounts).toEqual([])
      expect(data.hashtags).toEqual([])
      expect(data.statuses).toHaveLength(1)
    })

    it('does not take the remote account resolution path when operators are present', async () => {
      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent('from:me https://remote.test/users/alice')}&resolve=true`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

      expect(response.status).toBe(200)
      expect(mockGetFederationSigningActor).not.toHaveBeenCalled()
      expect(mockGetActorPerson).not.toHaveBeenCalled()
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
      expect(mockGetActorFromId).toHaveBeenCalledTimes(1)
      expect(mockGetActorFromId).toHaveBeenCalledWith({ id: oauthActor.id })
      expect(mockSearchAccountIds).toHaveBeenCalledWith({
        scope: null,
        q: 'https://remote.test/users/alice',
        limit: 20,
        offset: 0,
        localDomain: 'llun.test'
      })
    })

    it('does not load the federation signing actor for operator-only queries with resolve=true', async () => {
      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent('from:me has:media')}&resolve=true`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

      expect(response.status).toBe(200)
      expect(mockGetFederationSigningActor).not.toHaveBeenCalled()
      expect(mockSearchAccountIds).not.toHaveBeenCalled()
      expect(mockSearchHashtags).not.toHaveBeenCalled()
      expect(mockSearchStatusIds).toHaveBeenCalledWith(
        expect.objectContaining({
          q: 'from:me has:media',
          parsedQuery: expect.objectContaining({
            hasOperators: true
          })
        })
      )
    })

    it('does not take the status URL resolve path when operators are present', async () => {
      // The URL leads so `isUrl(query)` is true (WHATWG URL accepts spaces in
      // paths); without the `!parsedQuery.hasOperators` guard on
      // `getResolvedStatus`, the route would look up and fetch this query.
      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent('https://remote.test/users/alice/statuses/1 from:me')}&type=statuses&resolve=true`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

      expect(response.status).toBe(200)
      expect(mockGetFederationSigningActor).not.toHaveBeenCalled()
      expect(mockGetStatus).not.toHaveBeenCalled()
      expect(mockGetStatusFromUrl).not.toHaveBeenCalled()
      expect(
        mockGetReadableStatusAndFetchedNoteForAction
      ).not.toHaveBeenCalled()
      expect(mockSearchStatusIds).toHaveBeenCalledWith(
        expect.objectContaining({
          parsedQuery: expect.objectContaining({
            hasOperators: true
          })
        })
      )
    })

    it('passes sort=relevance through to searchStatusIds', async () => {
      mockSearchStatusIds.mockResolvedValue([])

      const response = await GET(
        new NextRequest(
          'https://llun.test/api/v2/search?q=trail&type=statuses&sort=relevance',
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

      expect(response.status).toBe(200)
      expect(mockSearchStatusIds).toHaveBeenCalledWith(
        expect.objectContaining({
          q: 'trail',
          sort: 'relevance'
        })
      )
    })

    it.each([
      {
        label: 'unknown sort value',
        query: 'q=trail&type=statuses&sort=bogus'
      },
      { label: 'missing sort parameter', query: 'q=trail&type=statuses' }
    ])('defaults sort to latest for $label', async ({ query }) => {
      mockSearchStatusIds.mockResolvedValue([])

      const response = await GET(
        new NextRequest(`https://llun.test/api/v2/search?${query}`, {
          headers: { Authorization: 'Bearer read-search-token' }
        }),
        context
      )

      expect(response.status).toBe(200)
      expect(mockSearchStatusIds).toHaveBeenCalledWith(
        expect.objectContaining({
          q: 'trail',
          sort: 'latest'
        })
      )
    })
  })

  describe('Bluesky handles through a linked Bluesky account', () => {
    const blueskyId =
      'https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx'
    const searchAccounts = (q: string) =>
      GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent(q)}&type=accounts&resolve=true`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

    beforeEach(() => {
      mockGetBlueskyAccount.mockResolvedValue({ actorId: oauthActor.id })
      mockGetBlueskyFollow.mockResolvedValue(null)
      mockResolveBlueskyProfile.mockResolvedValue(blueskyId)
    })

    it('returns a followed Bluesky account when following=true&resolve=true with a bsky.app profile URL', async () => {
      mockSearchAccountIds.mockResolvedValueOnce([])
      mockIsCurrentActorFollowing.mockResolvedValue(false)
      mockGetBlueskyFollow.mockResolvedValueOnce({
        actorId: oauthActor.id,
        targetActorId: blueskyId,
        uri: 'at://did:plc:viewer/app.bsky.graph.follow/1',
        createdAt: Date.now()
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent('https://bsky.app/profile/river.bsky.social')}&type=accounts&resolve=true&following=true`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

      expect(response.status).toBe(200)
      expect(mockGetBlueskyFollow).toHaveBeenCalledWith({
        actorId: oauthActor.id,
        targetActorId: blueskyId
      })
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: [blueskyId]
      })
    })

    it('omits an unfollowed Bluesky account when following=true&resolve=true', async () => {
      mockSearchAccountIds.mockResolvedValueOnce([])
      mockIsCurrentActorFollowing.mockResolvedValue(false)
      mockGetBlueskyFollow.mockResolvedValueOnce(null)

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v2/search?q=${encodeURIComponent('https://bsky.app/profile/river.bsky.social')}&type=accounts&resolve=true&following=true`,
          { headers: { Authorization: 'Bearer read-search-token' } }
        ),
        context
      )

      expect(response.status).toBe(200)
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: []
      })
    })

    it.each([
      'river.bsky.social',
      'river.bsky.social@bsky.app',
      'https://bsky.app/profile/river.bsky.social'
    ])('resolves %s natively and puts it first', async (q) => {
      const response = await searchAccounts(q)

      expect(response.status).toBe(200)
      expect(mockResolveBlueskyProfile).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ id: oauthActor.id }),
        q
      )
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: [blueskyId, 'https://remote.test/users/alice']
      })
    })

    it('still prefers a local dotted username', async () => {
      const localActor = { id: 'https://llun.test/users/trail.runner' }
      mockGetActorFromUsername.mockImplementation(async ({ domain }) =>
        domain === 'llun.test' ? localActor : null
      )

      await searchAccounts('trail.runner')

      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: [localActor.id, 'https://remote.test/users/alice']
      })
    })

    it('keeps the Bridgy Fed path without a linked account', async () => {
      mockGetBlueskyAccount.mockResolvedValue(null)

      await searchAccounts('river.bsky.social')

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
      mockRecordActorIfNeeded.mockResolvedValue({ id: bridgedActorId })

      const response = await searchAccounts('river.bsky.social')

      expect(response.status).toBe(200)
      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
      expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
        account: 'river.bsky.social@bsky.brid.gy'
      })
      expect(mockGetMastodonActorsFromIds).toHaveBeenCalledWith({
        signedIn: true,
        ids: [bridgedActorId, 'https://remote.test/users/alice']
      })
    })
  })
})
