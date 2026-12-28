import { NextRequest } from 'next/server'

import { getConfig } from '@/lib/config'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'

import { GET } from './route'

const mockConfig = {
  host: 'llun.test',
  mediaStorage: { type: 'fs', path: '/tmp/uploads' }
}

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(() => mockConfig)
}))

const mockServerSettings = {
  posts: {
    maxCharacters: 500,
    maxMediaAttachments: 4
  },
  media: {
    maxFileSize: 10485760
  },
  polls: {
    maxOptions: 4,
    maxCharactersPerOption: 50,
    minExpirationSeconds: 300,
    maxExpirationSeconds: 2592000
  },
  features: {
    fitness: true
  }
}

vi.mock('@/lib/services/serverSettings', () => ({
  getResolvedServerSettings: vi.fn(async () => mockServerSettings)
}))

// The visited domain's own switches (Admin › Served domains): none turned off unless
// a test says so.
const mockDisabledFeatures = vi.hoisted(() => ({ list: [] as string[] }))
vi.mock('@/lib/services/domains/domainIdentity', () => ({
  resolveDomainIdentity: vi.fn(async () => ({
    disabledFeatures: mockDisabledFeatures.list
  }))
}))
vi.mock('@/lib/services/domains/servedDomainSnapshot', () => ({
  ensureServedDomainsFresh: vi.fn(async () => {})
}))
vi.mock('@/lib/services/guards/headerHost', () => ({
  headerHost: vi.fn(() => 'llun.test')
}))

let mockCurrentActor: Actor
let mockDatabase: {
  getActorsForAccount: ReturnType<typeof vi.fn>
  getNotificationsCount: ReturnType<typeof vi.fn>
  countOpenReports: ReturnType<typeof vi.fn>
  getLists: ReturnType<typeof vi.fn>
  getActorSettings: ReturnType<typeof vi.fn>
  getBlueskyAccount: ReturnType<typeof vi.fn>
  getBillingSubscription: ReturnType<typeof vi.fn>
  getHeldPostIds: ReturnType<typeof vi.fn>
}

vi.mock('@/lib/services/guards/OAuthGuard', async () => ({
  isBearerAuthorizationHeader: (
    await vi.importActual<typeof import('@/lib/services/guards/OAuthGuard')>(
      '@/lib/services/guards/OAuthGuard'
    )
  ).isBearerAuthorizationHeader,
  OAuthGuardAnyScope:
    (
      _scopes: unknown,
      handle: (
        req: NextRequest,
        context: {
          database: typeof mockDatabase
          currentActor: typeof mockCurrentActor
          params: Promise<unknown>
        }
      ) => Promise<Response> | Response
    ) =>
    (req: NextRequest, context: { params: Promise<unknown> }) =>
      handle(req, {
        database: mockDatabase,
        currentActor: mockCurrentActor,
        params: context.params
      })
}))

describe('GET /api/v1/accounts/bootstrap', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDisabledFeatures.list = []
    vi.mocked(getConfig).mockReset()
    vi.mocked(getResolvedServerSettings).mockReset()
    vi.mocked(getConfig).mockReturnValue(
      mockConfig as unknown as ReturnType<typeof getConfig>
    )
    vi.mocked(getResolvedServerSettings).mockResolvedValue(
      mockServerSettings as unknown as Awaited<
        ReturnType<typeof getResolvedServerSettings>
      >
    )

    mockCurrentActor = {
      id: 'https://llun.test/users/alice',
      username: 'alice',
      domain: 'llun.test',
      name: 'Alice Cooper',
      iconUrl: 'https://llun.test/uploads/alice.png',
      headerImageUrl: 'https://llun.test/uploads/header.png',
      summary: 'Hello world',
      followersUrl: 'https://llun.test/users/alice/followers',
      inboxUrl: 'https://llun.test/users/alice/inbox',
      sharedInboxUrl: 'https://llun.test/inbox',
      followingCount: 10,
      followersCount: 20,
      statusCount: 30,
      lastStatusAt: 1700000000000,
      createdAt: 1690000000000,
      updatedAt: 1700000000000,
      publicKey: 'mock-key',
      account: {
        id: 'acc-1',
        email: 'alice@llun.test',
        role: 'admin',
        createdAt: 1690000000000,
        updatedAt: 1700000000000
      }
    } as Actor

    mockDatabase = {
      getActorsForAccount: vi.fn().mockResolvedValue([
        {
          id: 'https://llun.test/users/alice',
          username: 'alice',
          domain: 'llun.test',
          name: 'Alice Cooper',
          iconUrl: 'https://llun.test/uploads/alice.png',
          deletionStatus: null,
          deletionScheduledAt: null
        },
        {
          id: 'https://llun.test/users/alice_alt',
          username: 'alice_alt',
          domain: 'llun.test',
          name: 'Alice Alt',
          iconUrl: null,
          deletionStatus: 'scheduled',
          deletionScheduledAt: 1710000000000
        }
      ]),
      getNotificationsCount: vi.fn().mockResolvedValue(7),
      countOpenReports: vi.fn().mockResolvedValue(4),
      getLists: vi.fn().mockResolvedValue([
        {
          id: 'list-1',
          title: 'Close Friends',
          actorId: 'https://llun.test/users/alice'
        }
      ]),
      getActorSettings: vi.fn().mockResolvedValue({
        navOrder: ['account', 'explore', 'lists'],
        navHidden: ['bookmarks'],
        readingAutoplayGifs: true,
        readingExpandMedia: 'hide_all',
        postLineLimit: 12,
        readingGroupBoosts: false
      }),
      getBlueskyAccount: vi.fn().mockResolvedValue(null),
      getBillingSubscription: vi.fn().mockResolvedValue(null),
      getHeldPostIds: vi.fn().mockResolvedValue([])
    }
  })

  it('returns complete snapshot for authenticated session actor', async () => {
    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap')
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    const data = await res.json()

    expect(data.accountId).toBe('acc-1')
    expect(data.actorId).toBe('https://llun.test/users/alice')
    expect(data.host).toBe('llun.test')
    expect(data.mediaStorage).toBeUndefined()
    expect(data.instanceLimits).toEqual({
      maxStatusCharacters: 500,
      maxMediaFileSize: 10485760,
      maxMediaAttachments: 4,
      maxPollOptions: 4,
      maxPollOptionCharacters: 50,
      minPollExpirationSeconds: 300,
      maxPollExpirationSeconds: 2592000,
      maxProfiles: null
    })
    expect(data.features).toEqual({ fitness: true })

    expect(data.actors).toEqual([
      {
        id: 'https://llun.test/users/alice',
        username: 'alice',
        domain: 'llun.test',
        name: 'Alice Cooper',
        iconUrl: 'https://llun.test/uploads/alice.png',
        deletionStatus: null,
        deletionScheduledAt: null
      },
      {
        id: 'https://llun.test/users/alice_alt',
        username: 'alice_alt',
        domain: 'llun.test',
        name: 'Alice Alt',
        iconUrl: null,
        deletionStatus: 'scheduled',
        deletionScheduledAt: 1710000000000
      }
    ])

    expect(data.unreadCount).toBe(7)
    expect(mockDatabase.getNotificationsCount).toHaveBeenCalledWith({
      actorId: 'https://llun.test/users/alice',
      onlyUnread: true,
      limit: 1000
    })

    expect(data.lists).toEqual([{ id: 'list-1', title: 'Close Friends' }])

    // Served sanitized: a pre-Profile 'account' comes back as 'profile'.
    expect(data.navOrder).toEqual(['profile', 'explore', 'lists'])
    expect(data.navHidden).toEqual(['bookmarks'])
    expect(data.readingAutoplayGifs).toBe(true)
    expect(data.readingExpandMedia).toBe('hide_all')
    expect(data.postLineLimit).toBe(12)
    expect(data.readingGroupBoosts).toBe(false)
    expect(data.blueskyActorId).toBeNull()

    expect(data.user).toEqual({
      name: 'Alice Cooper',
      username: 'alice',
      handle: '@alice@llun.test',
      avatarUrl: 'https://llun.test/uploads/alice.png'
    })

    expect(data.currentActor).toEqual({
      id: 'https://llun.test/users/alice',
      username: 'alice',
      domain: 'llun.test',
      name: 'Alice Cooper',
      iconUrl: 'https://llun.test/uploads/alice.png'
    })

    expect(data.profile).toBeDefined()
    expect(data.profile.username).toBe('alice')
    expect(data.fitnessUrl).toBe('/fitness')
    expect(data.galleryUrl).toBe('/gallery')
    expect(data.isAdmin).toBe(true)
    // The Admin item's unresolved report count, capped at 100.
    expect(data.openReportCount).toBe(4)
    expect(mockDatabase.countOpenReports).toHaveBeenCalledWith({ limit: 100 })
    expect(data.isMediaUploadEnabled).toBe(true)
    expect(typeof data.currentTime).toBe('number')
    expect(typeof data.savedAt).toBe('number')
  })

  it('handles user without custom actorSettings using sensible defaults', async () => {
    mockDatabase.getActorSettings.mockResolvedValue(null)
    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap')
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    const data = await res.json()

    expect(data.navOrder).toBeUndefined()
    expect(data.navHidden).toBeUndefined()
    expect(data.readingAutoplayGifs).toBe(false)
    expect(data.readingExpandMedia).toBe('default')
    expect(data.postLineLimit).toBeUndefined()
    expect(data.readingGroupBoosts).toBe(true)
  })

  it('sets isAdmin to false and fitnessUrl to undefined when non-admin and fitness disabled', async () => {
    mockCurrentActor = {
      ...mockCurrentActor,
      account: {
        ...mockCurrentActor.account!,
        role: 'user'
      }
    }
    vi.mocked(getResolvedServerSettings).mockResolvedValueOnce({
      ...mockServerSettings,
      features: { fitness: false }
    } as unknown as Awaited<ReturnType<typeof getResolvedServerSettings>>)

    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap')
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    const data = await res.json()

    expect(data.isAdmin).toBe(false)
    expect(data.fitnessUrl).toBeUndefined()
    expect(data.openReportCount).toBe(0)
    expect(mockDatabase.countOpenReports).not.toHaveBeenCalled()
  })

  it('leaves the open report count out of a bearer-token (third-party) request', async () => {
    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap', {
      headers: { Authorization: 'Bearer some-token' }
    })
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    const data = await res.json()

    expect(data.isAdmin).toBe(true)
    expect(data).not.toHaveProperty('openReportCount')
    expect(mockDatabase.countOpenReports).not.toHaveBeenCalled()
  })

  it('says whether the actor has a linked Bluesky account', async () => {
    mockDatabase.getBlueskyAccount.mockResolvedValueOnce({
      actorId: 'https://llun.test/users/alice',
      did: 'did:plc:alice'
    })
    const linked = await GET(
      new NextRequest('https://llun.test/api/v1/accounts/bootstrap'),
      { params: Promise.resolve({}) }
    )
    const linkedData = await linked.json()
    expect(linkedData.hasBlueskyAccount).toBe(true)
    expect(linkedData.blueskyActorId).toBe(
      'https://bsky.app/profile/did:plc:alice'
    )
    expect(mockDatabase.getBlueskyAccount).toHaveBeenCalledWith({
      actorId: 'https://llun.test/users/alice'
    })

    const unlinked = await GET(
      new NextRequest('https://llun.test/api/v1/accounts/bootstrap'),
      { params: Promise.resolve({}) }
    )
    const unlinkedData = await unlinked.json()
    expect(unlinkedData.hasBlueskyAccount).toBe(false)
    expect(unlinkedData.blueskyActorId).toBeNull()
  })

  it('leaves the linked Bluesky account out of a bearer-token (third-party) request', async () => {
    mockDatabase.getBlueskyAccount.mockResolvedValue({
      actorId: 'https://llun.test/users/alice',
      did: 'did:plc:alice'
    })
    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap', {
      headers: { Authorization: 'Bearer some-token' }
    })
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data).not.toHaveProperty('hasBlueskyAccount')
    expect(data).not.toHaveProperty('blueskyActorId')
    expect(mockDatabase.getBlueskyAccount).not.toHaveBeenCalled()
  })

  it('drops fitness from the bootstrap when the visited domain turns it off', async () => {
    mockDisabledFeatures.list = ['fitness']

    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap')
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    const data = await res.json()

    expect(data.fitnessUrl).toBeUndefined()
    expect(data.features.fitness).toBe(false)
  })

  it('keeps fitness when the domain turns off other features', async () => {
    mockDisabledFeatures.list = ['explore', 'messages']

    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap')
    const res = await GET(req, { params: Promise.resolve({}) })

    const data = await res.json()
    expect(data.fitnessUrl).toBe('/fitness')
    expect(data.features.fitness).toBe(true)
  })

  it('rejects with 401 when currentActor has no account', async () => {
    mockCurrentActor = {
      ...mockCurrentActor,
      account: undefined
    }

    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap')
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(401)
    const data = await res.json()
    expect(data).toEqual({ error: 'Unauthorized' })
  })

  it('returns 500 when database throws', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    mockDatabase.getActorsForAccount.mockRejectedValueOnce(
      new Error('Database connection failed')
    )

    const req = new NextRequest('https://llun.test/api/v1/accounts/bootstrap')
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(500)
    const data = await res.json()
    expect(data).toEqual({ error: 'Internal Server Error' })
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('lists the posts being checked for the own app of an account on a plan', async () => {
    const get = async (headers?: HeadersInit) =>
      (
        await GET(
          new NextRequest('https://llun.test/api/v1/accounts/bootstrap', {
            headers
          }),
          { params: Promise.resolve({}) }
        )
      ).json()

    mockDatabase.getHeldPostIds.mockResolvedValue(['held-1'])
    mockDatabase.getBillingSubscription.mockClear()
    expect((await get()).heldPostIds).toEqual([])
    expect(mockDatabase.getHeldPostIds).not.toHaveBeenCalled()
    // The plan is read once for everything that depends on it.
    expect(mockDatabase.getBillingSubscription).toHaveBeenCalledTimes(1)

    mockDatabase.getBillingSubscription.mockResolvedValue({
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      billingInterval: 'month',
      lapsedAt: null
    })
    expect((await get()).heldPostIds).toEqual(['held-1'])
    mockDatabase.getHeldPostIds.mockClear()
    expect(await get({ Authorization: 'Bearer token' })).not.toHaveProperty(
      'heldPostIds'
    )
    expect(mockDatabase.getHeldPostIds).not.toHaveBeenCalled()
  })

  it("tells the member's own app that the plan ended, and no other", async () => {
    const lapsedAt = Date.now() - 50 * 24 * 60 * 60 * 1000
    mockDatabase.getBillingSubscription.mockResolvedValue({
      plan: 'shared',
      status: 'canceled',
      provider: 'stripe',
      billingInterval: 'month',
      lapsedAt
    })
    const get = async (headers?: HeadersInit) =>
      (
        await GET(
          new NextRequest('https://llun.test/api/v1/accounts/bootstrap', {
            headers
          }),
          { params: Promise.resolve({}) }
        )
      ).json()

    const own = await get()
    expect(own.planLapsed).toEqual({
      access: 'frozen',
      lapsedAt,
      interval: 'month'
    })
    expect(own.instanceLimits.maxProfiles).toBe(1)
    expect(await get({ Authorization: 'Bearer token' })).not.toHaveProperty(
      'planLapsed'
    )
  })
})
