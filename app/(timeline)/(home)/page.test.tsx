import { type ReactNode, isValidElement } from 'react'

import { MainPageTimeline } from '@/app/(timeline)/MainPageTimeline'
import { Landing } from '@/app/(timeline)/landing/Landing'
import { PlanLapsedNotice } from '@/lib/components/billing/PlanLapsedNotice'
import { OfflineCacheSeeder } from '@/lib/components/offline/OfflineCacheSeeder'
import { getPlanPrices } from '@/lib/services/billing/stripe/prices'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'
import { Timeline } from '@/lib/services/timelines/types'
import { Actor } from '@/lib/types/domain/actor'
import { Status } from '@/lib/types/domain/status'

import Page, { generateMetadata } from './page'

const findElementByType = (
  node: ReactNode,
  type: unknown
): { props: Record<string, unknown> } | null => {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementByType(child, type)
      if (found) return found
    }
    return null
  }
  if (!isValidElement(node)) return null
  if (node.type === type) return node as { props: Record<string, unknown> }
  const props = node.props as { children?: ReactNode }
  return findElementByType(props?.children, type)
}

const mockGetConfig = vi.fn()
const mockGetDatabase = vi.fn()
const mockGetResolvedServerSettings = vi.fn()
const mockGetServerAuthSession = vi.fn()
const mockGetActorFromSession = vi.fn()
const mockGetPayingActorFromSession = vi.fn()
const mockGetBillingSubscription = vi.fn()
const mockGetCachedLocalPublicStatusesCount = vi.fn()
const mockGetFilteredStatusPage = vi.fn()
const mockGetFilteredTimelinePage = vi.fn()
const mockGetActorSettings = vi.fn()
const mockGetBlueskyAccount = vi.fn()
const mockGetUnattachedMedia = vi.fn()
const mockCountSentFollowRequests = vi.fn()
const mockGetBlueskyFollowTargetIds = vi.fn()
const mockLoggerError = vi.fn()

// The page reads the sign-ups of the domain it is visited on, which needs a
// request; these tests render the page directly, so answer for the primary.
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`)
  }
}))

vi.mock('@/lib/services/billing/stripe/prices', () => ({
  getPlanPrices: vi.fn()
}))

vi.mock('@/lib/services/domains/visitedSignUpDomain', () => ({
  getVisitedSignUpDomain: vi.fn(async () => ({
    domain: 'test.llun.dev',
    displayName: 'Activities',
    source: 'primary',
    open: true,
    allowEmails: []
  }))
}))

// The landing names the domain it is visited on; answer for the primary,
// named in Admin › Server settings (not ACTIVITIES_SERVICE_NAME, see getConfig below).
vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: vi.fn()
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLoggerError(...args),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

vi.mock('@/lib/config', () => ({
  getConfig: () => mockGetConfig(),
  getBaseURL: () => 'https://canonical.example',
  buildBaseURL: (host: string) => `https://${host}`
}))

vi.mock('@/lib/services/domains/localScope', () => ({
  getVisitedLocalDomainScope: async () => null
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockGetDatabase()
}))

vi.mock('@/lib/services/serverSettings', () => ({
  getResolvedServerSettings: () => mockGetResolvedServerSettings()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerAuthSession()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: (...args: unknown[]) => mockGetActorFromSession(...args),
  getPayingActorFromSession: () => mockGetPayingActorFromSession()
}))

vi.mock('@/lib/services/timelines/localPublicCount', () => ({
  getCachedLocalPublicStatusesCount: (...args: unknown[]) =>
    mockGetCachedLocalPublicStatusesCount(...args)
}))

vi.mock('@/lib/services/timelines/getFilteredTimelinePage', () => ({
  getFilteredStatusPage: (...args: unknown[]) =>
    mockGetFilteredStatusPage(...args),
  getFilteredTimelinePage: (...args: unknown[]) =>
    mockGetFilteredTimelinePage(...args)
}))

const mockActor: Actor = {
  id: 'https://llun.social/users/testuser',
  username: 'testuser',
  domain: 'llun.social',
  name: 'Test User',
  summary: '',
  followersUrl: 'https://llun.social/users/testuser/followers',
  inboxUrl: 'https://llun.social/users/testuser/inbox',
  sharedInboxUrl: 'https://llun.social/inbox',
  publicKey: 'pubkey',
  followingCount: 10,
  followersCount: 20,
  statusCount: 30,
  lastStatusAt: Date.now(),
  createdAt: Date.now(),
  updatedAt: Date.now()
}

const mockStatus: Status = {
  id: 'https://llun.social/users/testuser/statuses/1',
  url: 'https://llun.social/users/testuser/statuses/1',
  actorId: mockActor.id,
  actor: null,
  type: 'Note',
  text: 'Hello world',
  summary: null,
  reply: '',
  replies: [],
  totalReplies: 0,
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  to: ['https://www.w3.org/ns/activitystreams#Public'],
  cc: [],
  edits: [],
  attachments: [],
  tags: [],
  isLocalActor: true,
  createdAt: Date.now(),
  updatedAt: Date.now()
}

describe('(timeline)/(home) page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetConfig.mockReturnValue({
      host: 'llun.social',
      serviceName: 'Activities',
      mediaStorage: {}
    })
    mockGetDatabase.mockReturnValue({
      getActorSettings: mockGetActorSettings,
      getBlueskyAccount: mockGetBlueskyAccount,
      getBillingSubscription: mockGetBillingSubscription,
      getUnattachedMedia: mockGetUnattachedMedia,
      countSentFollowRequests: mockCountSentFollowRequests,
      getBlueskyFollowTargetIds: mockGetBlueskyFollowTargetIds,
      getTimeline: vi.fn()
    })
    mockGetUnattachedMedia.mockResolvedValue([])
    mockGetResolvedServerSettings.mockResolvedValue({
      registrations: { open: true },
      features: { fitness: true, explore: true, messages: true }
    })
    vi.mocked(getVisitedDomainIdentity).mockResolvedValue({
      domain: 'test.llun.dev',
      source: 'primary',
      name: 'Llun Social',
      description: '',
      contactEmail: '',
      termsOfService: null,
      privacyPolicy: null,
      disabledFeatures: []
    } as unknown as Awaited<ReturnType<typeof getVisitedDomainIdentity>>)
    mockGetServerAuthSession.mockResolvedValue(null)
    mockGetActorFromSession.mockResolvedValue(null)
    mockGetPayingActorFromSession.mockResolvedValue(null)
    mockGetBillingSubscription.mockResolvedValue(null)
    mockGetCachedLocalPublicStatusesCount.mockResolvedValue(0)
    mockGetFilteredStatusPage.mockResolvedValue({ statuses: [] })
    mockGetFilteredTimelinePage.mockResolvedValue({
      statuses: [mockStatus],
      nextMaxStatusId: 'next-123'
    })
    mockGetActorSettings.mockResolvedValue({ postLineLimit: 5 })
    mockGetBlueskyAccount.mockResolvedValue(null)
    mockCountSentFollowRequests.mockResolvedValue(0)
    mockGetBlueskyFollowTargetIds.mockResolvedValue([])
  })

  afterEach(() => vi.unstubAllEnvs())

  it('renders Landing for logged-out visitors with preview posts when above threshold', async () => {
    mockGetCachedLocalPublicStatusesCount.mockResolvedValue(100)
    mockGetFilteredStatusPage.mockResolvedValue({ statuses: [mockStatus] })

    const node = await Page()
    const landing = findElementByType(node, Landing)

    expect(landing).not.toBeNull()
    expect(landing?.props.host).toBe('llun.social')
    expect(landing?.props.serviceName).toBe('Llun Social')
    expect(landing?.props.signupOpen).toBe(true)
    expect(landing?.props.statuses).toHaveLength(1)
    expect(mockGetFilteredStatusPage).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 20,
        surface: 'public'
      })
    )
  })

  it('renders Landing for logged-out visitors without preview posts when below threshold', async () => {
    mockGetCachedLocalPublicStatusesCount.mockResolvedValue(50)

    const node = await Page()
    const landing = findElementByType(node, Landing)

    expect(landing).not.toBeNull()
    expect(landing?.props.statuses).toHaveLength(0)
    expect(mockGetFilteredStatusPage).not.toHaveBeenCalled()
  })

  it('degrades to Landing without posts and logs error when fetching public posts fails', async () => {
    mockGetCachedLocalPublicStatusesCount.mockRejectedValue(
      new Error('Database timeout')
    )

    const node = await Page()
    const landing = findElementByType(node, Landing)

    expect(landing).not.toBeNull()
    expect(landing?.props.statuses).toHaveLength(0)
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Failed to load public posts for the landing page'
      })
    )
  })

  it.each([
    ['is on', true, [], true],
    ['is off on the server', false, [], false],
    ['is off on the domain', true, ['fitness' as const], false]
  ])(
    'tells the landing whether Fitness %s',
    async (_, fitness, disabledFeatures, hasFitness) => {
      mockGetResolvedServerSettings.mockResolvedValue({
        features: { fitness, explore: true, messages: true }
      })
      vi.mocked(getVisitedDomainIdentity).mockResolvedValue({
        domain: 'run.example',
        name: 'Run Club',
        description: '',
        disabledFeatures
      } as unknown as Awaited<ReturnType<typeof getVisitedDomainIdentity>>)

      const landing = findElementByType(await Page(), Landing)
      expect(landing?.props.hasFitness).toBe(hasFitness)
    }
  )

  describe('the title and link preview', () => {
    const visit = (identity: object) =>
      vi.mocked(getVisitedDomainIdentity).mockResolvedValue({
        domain: 'run.example',
        name: 'Run Club',
        description: ' Runs and\nphotos. ',
        isPaid: false,
        disabledFeatures: [],
        ...identity
      } as unknown as Awaited<ReturnType<typeof getVisitedDomainIdentity>>)

    it.each([
      ['its name when that is short', {}, 'Run Club'],
      ['its shortened name', { name: 'Activities.next' }, 'Activities'],
      ['its short name', { shortName: 'Runs' }, 'Runs']
    ])(
      'is only the domain for a member, with no card: %s',
      async (_, identity, title) => {
        visit(identity)
        mockGetActorFromSession.mockResolvedValue(mockActor)
        expect(await generateMetadata()).toEqual({ title: { absolute: title } })
      }
    )

    it('is the domain itself signed out', async () => {
      visit({})
      const card = {
        title: 'Run Club',
        description: 'Runs and photos.',
        images: [
          {
            url: 'https://canonical.example/icon-512.png',
            width: 512,
            height: 512,
            alt: 'Run Club'
          }
        ]
      }
      expect(await generateMetadata()).toEqual({
        title: { absolute: 'Run Club' },
        description: 'Runs and photos.',
        openGraph: {
          type: 'website',
          siteName: 'Run Club',
          url: 'https://run.example',
          ...card
        },
        twitter: { card: 'summary', ...card }
      })
    })

    it("does not name the server's own address on a paid domain", async () => {
      visit({ isPaid: true, description: '' })
      const metadata = await generateMetadata()
      expect(JSON.stringify(metadata)).not.toContain('canonical.example')
      expect(metadata.openGraph?.images).toEqual([
        expect.objectContaining({ url: 'https://run.example/icon-512.png' })
      ])
      expect(metadata.description).toBe('Posts and fitness activity.')
    })

    const builtIn = 'Personal activity pub server with Next.js'
    it.each([
      [
        { description: builtIn, name: 'Activities.next' },
        'Posts and fitness activity on run.example.'
      ],
      [
        {
          description: builtIn,
          name: 'Activities.next',
          disabledFeatures: ['fitness']
        },
        'Posts and photos on run.example.'
      ],
      [
        { description: builtIn },
        'Posts and fitness activity, on a server you own.'
      ]
    ])(
      'says something real where nobody wrote a description (%j)',
      async (identity, description) => {
        visit(identity)
        const metadata = await generateMetadata()
        expect(metadata.description).toBe(description)
        expect(metadata.openGraph?.description).toBe(description)
        expect(metadata.twitter?.description).toBe(description)
      }
    )
  })

  it('renders MainPageTimeline for signed-in actors', async () => {
    mockGetActorFromSession.mockResolvedValue(mockActor)

    const node = await Page()
    const timeline = findElementByType(node, MainPageTimeline)

    expect(timeline).not.toBeNull()
    expect(timeline?.props.host).toBe('llun.social')
    expect(timeline?.props.initialNextMaxStatusId).toBe('next-123')
    expect(timeline?.props.isMediaUploadEnabled).toBe(true)
    expect(timeline?.props.postLineLimit).toBe(5)
    expect(timeline?.props.statuses).toHaveLength(1)
    // The first page follows the Reading switches' defaults: own posts
    // shown, own boosts hidden.
    expect(mockGetFilteredTimelinePage).toHaveBeenCalledWith({
      database: expect.anything(),
      timeline: Timeline.MAIN,
      actorId: mockActor.id,
      homeExcludes: {
        direct: false,
        reblogs: false,
        quotes: false,
        replies: false,
        ownPostsOf: undefined,
        ownBoostsOf: mockActor.id
      }
    })
  })

  describe('Get started list', () => {
    const newMember = { ...mockActor, followingCount: 0, statusCount: 0 }
    const getGetStarted = async (searchParams?: Record<string, string>) => {
      const node = await Page(
        searchParams ? { searchParams: Promise.resolve(searchParams) } : {}
      )
      return findElementByType(node, MainPageTimeline)?.props.getStarted
    }
    const showPosts = (statuses: Status[], nextMaxStatusId?: string) =>
      mockGetFilteredTimelinePage.mockResolvedValue({
        statuses,
        nextMaxStatusId: nextMaxStatusId ?? null
      })

    beforeEach(() => {
      mockGetActorFromSession.mockResolvedValue(newMember)
      mockGetFilteredTimelinePage.mockResolvedValue({
        statuses: [],
        nextMaxStatusId: null
      })
    })

    it('starts on an empty timeline with every step open', async () => {
      expect(await getGetStarted()).toEqual({
        isFollowing: false,
        hasProfile: false,
        hasPosted: false
      })
    })

    it('has the email step, ticked, where the server sends email', async () => {
      mockGetConfig.mockReturnValue({ host: 'llun.social', email: {} })
      mockGetActorFromSession.mockResolvedValue({
        ...newMember,
        account: {
          id: 'account-1',
          email: 'member@llun.test',
          emailVerified: true
        }
      })
      expect(await getGetStarted()).toMatchObject({ isEmailConfirmed: true })
    })

    it("stays on a reload above the member's own first post", async () => {
      mockGetActorFromSession.mockResolvedValue({
        ...newMember,
        statusCount: 1
      })
      showPosts([mockStatus])
      expect(await getGetStarted()).toMatchObject({
        isFollowing: false,
        hasPosted: true
      })
    })

    it("stays above the linked member's own Bluesky posts", async () => {
      mockGetBlueskyAccount.mockResolvedValue({ did: 'did:plc:member' })
      showPosts([
        { ...mockStatus, actorId: 'https://bsky.app/profile/did:plc:member' }
      ])
      expect(await getGetStarted()).not.toBeNull()

      showPosts([
        { ...mockStatus, actorId: 'https://bsky.app/profile/did:plc:mira' }
      ])
      expect(await getGetStarted()).toBeNull()
    })

    it("is gone once somebody else's post is in the timeline", async () => {
      showPosts([mockStatus, { ...mockStatus, actorId: 'https://a.test/u/1' }])
      expect(await getGetStarted()).toBeNull()
      expect(mockCountSentFollowRequests).not.toHaveBeenCalled()
    })

    it('is gone once hidden, asking nothing more', async () => {
      mockGetActorSettings.mockResolvedValue({ getStartedHidden: true })
      expect(await getGetStarted()).toBeNull()
      expect(mockCountSentFollowRequests).not.toHaveBeenCalled()
    })

    it('is not shown while older posts may still load', async () => {
      showPosts([], 'next-1')
      expect(await getGetStarted()).toBeNull()
    })

    it('is not shown for a network filter that finds nothing', async () => {
      mockGetBlueskyAccount.mockResolvedValue({ id: 'bluesky-1' })
      expect(await getGetStarted({ network: 'bluesky' })).toBeNull()
    })

    it('counts a follow request nobody has answered yet', async () => {
      mockCountSentFollowRequests.mockResolvedValue(1)
      expect(await getGetStarted()).toMatchObject({ isFollowing: true })
      expect(mockGetBlueskyFollowTargetIds).not.toHaveBeenCalled()
    })

    it('counts a Bluesky follow of a linked member', async () => {
      mockGetBlueskyAccount.mockResolvedValue({ id: 'bluesky-1' })
      mockGetBlueskyFollowTargetIds.mockResolvedValue(['did:plc:mira'])
      expect(await getGetStarted()).toMatchObject({ isFollowing: true })
    })

    it('asks about no other follows once somebody is followed', async () => {
      mockGetActorFromSession.mockResolvedValue({
        ...newMember,
        followingCount: 1
      })
      expect(await getGetStarted()).toMatchObject({ isFollowing: true })
      expect(mockCountSentFollowRequests).not.toHaveBeenCalled()
    })
  })

  it('applies the stored Reading switches to the first page', async () => {
    mockGetActorFromSession.mockResolvedValue({
      ...mockActor,
      readingShowOwnPosts: false,
      readingShowOwnBoosts: true
    })

    await Page({ searchParams: Promise.resolve({}) })

    expect(mockGetFilteredTimelinePage).toHaveBeenCalledWith(
      expect.objectContaining({
        homeExcludes: expect.objectContaining({
          ownPostsOf: mockActor.id,
          ownBoostsOf: undefined
        })
      })
    )
  })

  describe('the network menu', () => {
    const render = async (network?: string) => {
      const node = await Page({
        searchParams: Promise.resolve(network ? { network } : {})
      })
      return { node, timeline: findElementByType(node, MainPageTimeline) }
    }

    beforeEach(() => {
      mockGetActorFromSession.mockResolvedValue(mockActor)
    })

    it('is absent and ignores ?network= without a linked Bluesky account', async () => {
      const { node, timeline } = await render('bluesky')

      expect(timeline?.props.hasNetworkMenu).toBe(false)
      expect(timeline?.props.network).toBeUndefined()
      expect(mockGetFilteredTimelinePage).toHaveBeenCalledWith(
        expect.objectContaining({ network: undefined })
      )
      expect(findElementByType(node, OfflineCacheSeeder)).not.toBeNull()
      expect(mockGetBlueskyAccount).toHaveBeenCalledWith({
        actorId: mockActor.id
      })
    })

    it('offers the menu to a linked actor and reads the mixed Home', async () => {
      mockGetBlueskyAccount.mockResolvedValue({ actorId: mockActor.id })

      const { timeline } = await render()

      expect(timeline?.props.hasNetworkMenu).toBe(true)
      expect(timeline?.props.network).toBeUndefined()
    })

    it.each(['bluesky', 'activitypub'] as const)(
      'filters Home to %s for a linked actor',
      async (network) => {
        mockGetBlueskyAccount.mockResolvedValue({ actorId: mockActor.id })

        const { node, timeline } = await render(network)

        expect(timeline?.props.hasNetworkMenu).toBe(true)
        expect(mockGetFilteredTimelinePage).toHaveBeenCalledWith(
          expect.objectContaining({ timeline: Timeline.MAIN, network })
        )
        expect(timeline?.props.network).toBe(network)
        // The filtered first page must not overwrite the mixed Home's cache.
        expect(findElementByType(node, OfflineCacheSeeder)).toBeNull()
      }
    )

    it('ignores an unknown ?network= value', async () => {
      mockGetBlueskyAccount.mockResolvedValue({ actorId: mockActor.id })

      const { timeline } = await render('nostr')

      expect(timeline?.props.hasNetworkMenu).toBe(true)
      expect(timeline?.props.network).toBeUndefined()
    })
  })

  describe('composer photos from ?media=', () => {
    const unposted = (id: string, description = '') => ({
      id,
      actorId: mockActor.id,
      description,
      original: {
        path: `medias/${id}.jpg`,
        bytes: 10,
        mimeType: 'image/jpeg',
        metaData: { width: 800, height: 600 }
      },
      thumbnail: null
    })

    beforeEach(() => {
      mockGetActorFromSession.mockResolvedValue(mockActor)
    })

    it('opens the composer with no photos by default', async () => {
      const node = await Page({ searchParams: Promise.resolve({}) })
      const timeline = findElementByType(node, MainPageTimeline)

      expect(timeline?.props.initialMedia).toEqual([])
      expect(mockGetUnattachedMedia).not.toHaveBeenCalled()
    })

    it('opens the composer with the actor’s own unposted photos and their alt text', async () => {
      mockGetUnattachedMedia.mockResolvedValue([
        unposted('4', 'A heron'),
        unposted('3')
      ])

      const node = await Page({
        searchParams: Promise.resolve({ media: '3,4,nope' })
      })
      const timeline = findElementByType(node, MainPageTimeline)

      expect(mockGetUnattachedMedia).toHaveBeenCalledWith({
        actorId: mockActor.id,
        mediaIds: ['3', '4']
      })
      expect(timeline).toBeDefined()
      expect(
        (timeline!.props.initialMedia as { id: string; name?: string }[]).map(
          (attachment) => [attachment.id, attachment.name]
        )
      ).toEqual([
        ['3', undefined],
        ['4', 'A heron']
      ])
    })

    it('leaves out the ids the database does not give back', async () => {
      mockGetUnattachedMedia.mockResolvedValue([unposted('3')])

      const node = await Page({
        searchParams: Promise.resolve({ media: '3,9' })
      })
      const timeline = findElementByType(node, MainPageTimeline)

      expect(timeline).toBeDefined()
      expect(
        (timeline!.props.initialMedia as { id: string }[]).map(
          (attachment) => attachment.id
        )
      ).toEqual(['3'])
    })

    it('ignores ?media= for logged-out visitors', async () => {
      mockGetActorFromSession.mockResolvedValue(null)

      const node = await Page({ searchParams: Promise.resolve({ media: '3' }) })

      expect(findElementByType(node, Landing)).not.toBeNull()
      expect(mockGetUnattachedMedia).not.toHaveBeenCalled()
    })
  })

  describe('plans', () => {
    const account = { id: 'account-1' }
    const plan = {
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      lapsedAt: null
    }

    it('sends an account that has not paid to the page to pay on', async () => {
      mockGetPayingActorFromSession.mockResolvedValue({ ...mockActor, account })
      mockGetBillingSubscription.mockResolvedValue({
        ...plan,
        status: 'pending'
      })
      await expect(Page()).rejects.toThrow('REDIRECT:/account/billing')
    })

    it('shows the start page to an unapproved account without a plan', async () => {
      mockGetPayingActorFromSession.mockResolvedValue({ ...mockActor, account })
      expect(findElementByType(await Page(), Landing)).not.toBeNull()
    })

    it('tells the start page of a paid domain what it costs', async () => {
      const prices = {
        month: { amount: 300, currency: 'USD' },
        year: { amount: 3600, currency: 'USD' }
      }
      vi.mocked(getPlanPrices).mockResolvedValue(prices)
      vi.mocked(getVisitedSignUpDomain).mockResolvedValueOnce({
        open: true,
        full: false,
        plan: 'shared',
        domain: 'paid.example'
      } as Awaited<ReturnType<typeof getVisitedSignUpDomain>>)
      vi.mocked(getVisitedDomainIdentity).mockResolvedValueOnce({
        domain: 'paid.example',
        name: 'Paid',
        description: 'A calm place.',
        isPaid: true,
        termsOfService: null,
        privacyPolicy: { markdown: 'x', updatedAt: null, source: 'domain' }
      } as Awaited<ReturnType<typeof getVisitedDomainIdentity>>)
      vi.stubEnv(
        'ACTIVITIES_BILLING_SHARED_STORAGE_BYTES',
        String(4 * 1024 ** 3)
      )

      const landing = findElementByType(await Page(), Landing)
      expect(getPlanPrices).toHaveBeenCalledWith('shared')
      expect(landing?.props).toMatchObject({
        prices,
        // The size comes from the setting, the rest from the plan.
        included: [
          'Photos and videos up to 4 GB',
          'Public posts are checked before they go out',
          'Cancel any time'
        ],
        agreement: { terms: false, privacy: true },
        // The paid domain itself, not the server's configured host.
        host: 'paid.example',
        paidDomain: { description: 'A calm place.' },
        signupOpen: true,
        signupFull: false
      })
    })

    it('offers no sign-up while Stripe does not say what the plan costs', async () => {
      vi.mocked(getPlanPrices).mockResolvedValue(null)
      vi.mocked(getVisitedSignUpDomain).mockResolvedValueOnce({
        open: true,
        full: false,
        plan: 'shared',
        domain: 'paid.example'
      } as Awaited<ReturnType<typeof getVisitedSignUpDomain>>)
      const landing = findElementByType(await Page(), Landing)
      expect(landing?.props).toMatchObject({ prices: null, signupOpen: false })
    })

    it('asks for no price where sign-up is free', async () => {
      const landing = findElementByType(await Page(), Landing)
      expect(landing?.props).toMatchObject({
        prices: null,
        paidDomain: null,
        signupOpen: true
      })
      expect(getPlanPrices).not.toHaveBeenCalled()
    })

    it('says above the composer that the plan ended', async () => {
      const lapsedAt = Date.now() - 20 * 24 * 60 * 60 * 1000
      mockGetActorFromSession.mockResolvedValue({ ...mockActor, account })
      mockGetBillingSubscription.mockResolvedValue({
        ...plan,
        status: 'canceled',
        lapsedAt
      })
      const timeline = findElementByType(await Page(), MainPageTimeline)
      const notice = findElementByType(
        timeline?.props.composerNotice as ReactNode,
        PlanLapsedNotice
      )
      expect(notice?.props).toEqual({ access: 'read_only', lapsedAt })
    })

    it('says nothing while the plan is paid', async () => {
      mockGetActorFromSession.mockResolvedValue({ ...mockActor, account })
      mockGetBillingSubscription.mockResolvedValue(plan)
      const timeline = findElementByType(await Page(), MainPageTimeline)
      expect(timeline?.props.composerNotice).toBeNull()
    })
  })
})
