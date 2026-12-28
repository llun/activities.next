/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { ReactNode } from 'react'

import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Layout from './layout'

const mockGetActorsForAccount = vi.fn()
const mockGetNotificationsCount = vi.fn()
const mockGetLists = vi.fn()
const mockGetAllServerSettings = vi.fn()
const mockGetActorSettings = vi.fn()
const mockCountOpenReports = vi.fn()
const mockGetBlueskyAccount = vi.fn()
const mockGetBillingSubscription = vi.fn()
const mockGetHeldPostIds = vi.fn()

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn() })
}))

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => ({
    getActorsForAccount: mockGetActorsForAccount,
    getNotificationsCount: mockGetNotificationsCount,
    getLists: mockGetLists,
    getAllServerSettings: mockGetAllServerSettings,
    getActorSettings: mockGetActorSettings,
    countOpenReports: mockCountOpenReports,
    getBlueskyAccount: mockGetBlueskyAccount,
    getBillingSubscription: mockGetBillingSubscription,
    getHeldPostIds: mockGetHeldPostIds
  }))
}))

// The visited domain's own switches (Admin › Served domains): none turned off unless
// a test says so.
const mockDisabledFeatures = vi.hoisted(() => ({ list: [] as string[] }))
const mockIdentityName = vi.hoisted(() => ({ value: 'Activities.next' }))
vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: vi.fn(async () => ({
    name: mockIdentityName.value,
    disabledFeatures: mockDisabledFeatures.list
  }))
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/types/domain/actor', () => ({
  getActorProfile: (actor: unknown) => actor,
  getMention: () => '@testuser@localhost'
}))

// Stubbed so the assertions can read the limit the layout publishes without
// rendering a composer.
vi.mock('@/lib/components/instance-limits', () => ({
  InstanceLimitsProvider: ({
    maxStatusCharacters,
    maxMediaAttachments,
    maxProfiles,
    children
  }: {
    maxStatusCharacters?: number
    maxMediaAttachments?: number
    maxProfiles?: number | null
    children: ReactNode
  }) => (
    <div
      data-testid="instance-limits"
      data-max={maxStatusCharacters}
      data-max-media-attachments={maxMediaAttachments}
      data-max-profiles={String(maxProfiles)}
    >
      {children}
    </div>
  )
}))

// Stubbed like the nav components below: the assertions only care that the
// layout seeds it from the actor's saved settings, not how it stores them.
vi.mock('@/lib/components/layout/nav-preferences-context', () => ({
  NavPreferencesProvider: ({
    initialOrder,
    initialHidden,
    children
  }: {
    initialOrder?: string[]
    initialHidden?: string[]
    children: ReactNode
  }) => (
    <div
      data-testid="nav-preferences"
      data-order={initialOrder?.join(',')}
      data-hidden={initialHidden?.join(',')}
    >
      {children}
    </div>
  )
}))

// Stubbed: the assertions only read whose preferences the layout seeds it with.
vi.mock('@/lib/components/preferences/PostModerationContext', () => ({
  PostModerationProvider: ({
    actorId,
    blueskyActorId,
    initialMediaDisplay,
    children
  }: {
    actorId: string | null
    blueskyActorId?: string | null
    initialMediaDisplay?: string
    children: ReactNode
  }) => (
    <div
      data-testid="post-moderation"
      data-actor-id={actorId ?? ''}
      data-bluesky-actor-id={blueskyActorId ?? ''}
      data-media-display={initialMediaDisplay ?? ''}
    >
      {children}
    </div>
  )
}))

vi.mock('@/lib/components/connection/ConnectionStatus', () => ({
  ConnectionAnnouncer: () => <div data-testid="connection-announcer" />,
  ConnectionStatusBar: () => <div data-testid="connection-bar" />,
  ConnectionStatusStrip: () => <div data-testid="connection-strip" />,
  ConnectionStatusHeaderStrip: () => (
    <div data-testid="connection-header-strip" />
  )
}))
vi.mock('@/app/(timeline)/PausedAccount', () => ({
  PausedAccount: ({
    access,
    interval,
    children
  }: {
    access: string
    interval: string
    children: ReactNode
  }) => (
    <div data-testid="paused" data-access={access} data-interval={interval}>
      {children}
    </div>
  )
}))
vi.mock('@/lib/components/drafts/DraftsProvider', () => ({
  DraftsProvider: ({
    accountId,
    actorId,
    heldPostIds,
    children
  }: {
    accountId: string
    actorId: string
    heldPostIds?: string[]
    children: ReactNode
  }) => (
    <div
      data-testid="drafts-provider"
      data-held-posts={heldPostIds?.join()}
      data-account-id={accountId}
      data-actor-id={actorId}
    >
      {children}
    </div>
  )
}))

vi.mock('@/lib/components/layout/sidebar', () => ({
  Sidebar: ({
    fitnessUrl,
    openReportCount,
    domainName
  }: {
    fitnessUrl?: string
    openReportCount?: number
    domainName?: string | null
  }) => (
    <div
      data-testid="sidebar"
      data-domain-name={domainName ?? ''}
      data-fitness={fitnessUrl ?? ''}
      data-open-reports={openReportCount}
    />
  )
}))
vi.mock('@/lib/components/session-keep-alive', () => ({
  SessionKeepAlive: () => <div data-testid="session-keep-alive" />
}))
vi.mock('@/lib/components/layout/mobile-nav', () => ({
  MobileNav: ({
    unreadCount,
    openReportCount,
    domainName
  }: {
    unreadCount?: number
    openReportCount?: number
    domainName?: string | null
  }) => (
    <div
      data-testid="mobile-nav"
      data-domain-name={domainName ?? ''}
      data-unread={unreadCount}
      data-open-reports={openReportCount}
    />
  )
}))
// Stubbed: the assertions only read what the layout seeds it with.
vi.mock('@/lib/components/layout/unread-count-context', () => ({
  UnreadCountProvider: ({
    actorId,
    count,
    renderedAt,
    children
  }: {
    actorId: string
    count: number
    renderedAt: number
    children: ReactNode
  }) => (
    <div
      data-testid="unread-count"
      data-actor-id={actorId}
      data-count={count}
      data-rendered-at={renderedAt}
    >
      {children}
    </div>
  )
}))
vi.mock('@/lib/components/layout/mobile-navigation-context', () => ({
  MobileNavigationProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="mobile-nav-provider">{children}</div>
  )
}))

const mockGetServerAuthSession = vi.mocked(getServerAuthSession)
const mockGetActorFromSession = vi.mocked(getActorFromSession)

const signedInActor = {
  id: 'https://localhost/users/testuser',
  username: 'testuser',
  domain: 'localhost',
  name: 'Test User',
  iconUrl: null,
  account: { id: 'account-1', role: 'user' }
}

const renderLayout = async () => {
  const element = await Layout({
    children: <div data-testid="child" />
  })
  render(element)
}

describe('(timeline) Layout', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDisabledFeatures.list = []
    mockIdentityName.value = 'Activities.next'
    mockGetServerAuthSession.mockResolvedValue(null)
    mockGetActorsForAccount.mockResolvedValue([])
    mockGetNotificationsCount.mockResolvedValue(0)
    mockCountOpenReports.mockResolvedValue(3)
    mockGetLists.mockResolvedValue([])
    mockGetActorSettings.mockResolvedValue(undefined)
    mockGetBlueskyAccount.mockResolvedValue(null)
    mockGetBillingSubscription.mockResolvedValue(null)
    mockGetAllServerSettings.mockResolvedValue([
      { key: 'posts.maxCharacters', value: 1000 }
    ])
  })

  it('renders children without nav chrome for logged-out visitors', async () => {
    // Logged-out visitors render chrome-less here: the home route renders a
    // full-bleed landing, and the federated reading surfaces add the public
    // top bar + footer via their own sub-layouts (PublicShell).
    mockGetActorFromSession.mockResolvedValue(null)

    await renderLayout()

    expect(screen.getByTestId('child')).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument()
    expect(screen.queryByTestId('mobile-nav')).not.toBeInTheDocument()
    // No provider either: a mounted one would put the compact bar and the
    // floating menu button on pages that must render as they did on main.
    expect(screen.queryByTestId('mobile-nav-provider')).not.toBeInTheDocument()
    expect(screen.queryByTestId('session-keep-alive')).not.toBeInTheDocument()
  })

  it('renders the nav chrome for signed-in users', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)

    await renderLayout()

    expect(screen.getByTestId('sidebar')).toBeInTheDocument()
    expect(screen.getByTestId('mobile-nav')).toBeInTheDocument()
    expect(screen.getByTestId('child')).toBeInTheDocument()
  })

  it.each([
    ['Field Notes', 'Field Notes'],
    ['Activities.next', '']
  ])('hands both navs the own name of %s', async (name, own) => {
    mockIdentityName.value = name
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'test@example.com' }
    } as Awaited<ReturnType<typeof getServerAuthSession>>)
    mockGetActorFromSession.mockResolvedValue(
      signedInActor as unknown as Awaited<
        ReturnType<typeof getActorFromSession>
      >
    )
    await renderLayout()

    for (const nav of ['sidebar', 'mobile-nav']) {
      expect(screen.getByTestId(nav)).toHaveAttribute('data-domain-name', own)
    }
  })

  it('counts the open reports for an admin and hands the count to both navs', async () => {
    mockGetActorFromSession.mockResolvedValue({
      ...signedInActor,
      account: { id: 'account-1', role: 'admin' }
    } as never)

    await renderLayout()

    expect(mockCountOpenReports).toHaveBeenCalledWith({ limit: 100 })
    expect(screen.getByTestId('sidebar')).toHaveAttribute(
      'data-open-reports',
      '3'
    )
    expect(screen.getByTestId('mobile-nav')).toHaveAttribute(
      'data-open-reports',
      '3'
    )
  })

  it('reads the posts being checked for an account on a plan only', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockGetHeldPostIds.mockResolvedValue(['held-1', 'held-2'])

    const { unmount } = render(await Layout({ children: null }))
    expect(mockGetHeldPostIds).not.toHaveBeenCalled()
    expect(screen.getByTestId('drafts-provider')).toHaveAttribute(
      'data-held-posts',
      ''
    )
    unmount()

    mockGetBillingSubscription.mockResolvedValue({
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      billingInterval: 'month',
      lapsedAt: null
    })
    await renderLayout()
    expect(mockGetHeldPostIds).toHaveBeenCalledWith({
      actorId: signedInActor.id,
      states: ['waiting', 'held', 'released', 'failed'],
      limit: 40
    })
    expect(screen.getByTestId('drafts-provider')).toHaveAttribute(
      'data-held-posts',
      'held-1,held-2'
    )
  })

  it('does not count reports for a non-admin', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)

    await renderLayout()

    expect(mockCountOpenReports).not.toHaveBeenCalled()
    expect(screen.getByTestId('sidebar')).toHaveAttribute(
      'data-open-reports',
      '0'
    )
    expect(screen.getByTestId('mobile-nav')).toHaveAttribute(
      'data-open-reports',
      '0'
    )
  })

  it('mounts the drafts provider, the status bar and the announcer for signed-in users', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)

    await renderLayout()

    const provider = screen.getByTestId('drafts-provider')
    expect(provider).toHaveAttribute('data-account-id', 'account-1')
    expect(provider).toHaveAttribute('data-actor-id', signedInActor.id)
    // The provider wraps the nav too (the Drafts badge) and the page.
    expect(provider).toContainElement(screen.getByTestId('sidebar'))
    expect(provider).toContainElement(screen.getByTestId('child'))
    // The bar is the first thing in the content column; the announcer is once.
    const bar = screen.getByTestId('connection-bar')
    expect(bar.nextElementSibling).toBe(screen.getByTestId('child'))
    expect(screen.getAllByTestId('connection-announcer')).toHaveLength(1)
    expect(screen.getByRole('main')).not.toContainElement(
      screen.getByTestId('connection-announcer')
    )
  })

  it('mounts none of the drafts or connection chrome for logged-out visitors', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    await renderLayout()

    expect(screen.queryByTestId('drafts-provider')).not.toBeInTheDocument()
    expect(screen.queryByTestId('connection-bar')).not.toBeInTheDocument()
    expect(screen.queryByTestId('connection-announcer')).not.toBeInTheDocument()
  })

  it('mounts SessionKeepAlive for signed-in users', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)

    await renderLayout()

    expect(screen.getByTestId('session-keep-alive')).toBeInTheDocument()
  })

  it('seeds the navigation store from the actor settings', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockGetActorSettings.mockResolvedValue({
      navOrder: ['settings', 'timeline'],
      navHidden: ['favorites']
    })

    await renderLayout()

    const store = screen.getByTestId('nav-preferences')
    expect(store).toHaveAttribute('data-order', 'settings,timeline')
    expect(store).toHaveAttribute('data-hidden', 'favorites')
  })

  it('seeds post moderation with the media display and the linked Bluesky account', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockGetActorSettings.mockResolvedValue({ readingExpandMedia: 'hide_all' })
    mockGetBlueskyAccount.mockResolvedValue({ did: 'did:plc:viewer' })

    await renderLayout()

    expect(mockGetBlueskyAccount).toHaveBeenCalledWith({
      actorId: signedInActor.id
    })
    const provider = screen.getByTestId('post-moderation')
    expect(provider).toHaveAttribute('data-actor-id', signedInActor.id)
    expect(provider).toHaveAttribute(
      'data-bluesky-actor-id',
      'https://bsky.app/profile/did:plc:viewer'
    )
    expect(provider).toHaveAttribute('data-media-display', 'hide_all')
    expect(provider).toContainElement(screen.getByTestId('child'))
  })

  it('seeds post moderation for a viewer with no linked account or settings', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)

    await renderLayout()

    const provider = screen.getByTestId('post-moderation')
    expect(provider).toHaveAttribute('data-bluesky-actor-id', '')
    expect(provider).toHaveAttribute('data-media-display', 'default')
  })

  it('gives signed-out visitors post moderation with no viewer', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    await renderLayout()

    const provider = screen.getByTestId('post-moderation')
    expect(provider).toHaveAttribute('data-actor-id', '')
    expect(provider).toContainElement(screen.getByTestId('child'))
    expect(mockGetBlueskyAccount).not.toHaveBeenCalled()
  })

  it('drops fitness from navigation when the instance turns the feature off', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockGetAllServerSettings.mockResolvedValue([
      { key: 'features.fitness', value: false }
    ])

    await renderLayout()

    expect(screen.getByTestId('sidebar')).toHaveAttribute('data-fitness', '')
  })

  it('shows fitness when the server has it on and the domain has not turned it off', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockDisabledFeatures.list = ['explore', 'messages']

    await renderLayout()

    expect(screen.getByTestId('sidebar')).toHaveAttribute(
      'data-fitness',
      '/fitness'
    )
  })

  it('drops fitness from navigation when the visited domain turns it off', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockDisabledFeatures.list = ['fitness']

    await renderLayout()

    expect(screen.getByTestId('sidebar')).toHaveAttribute('data-fitness', '')
  })

  it('does not turn a feature the server has off back on for a domain', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockGetAllServerSettings.mockResolvedValue([
      { key: 'features.fitness', value: false }
    ])
    mockDisabledFeatures.list = []

    await renderLayout()

    expect(screen.getByTestId('sidebar')).toHaveAttribute('data-fitness', '')
  })

  it.each([
    { description: 'signed-in visitors', actor: signedInActor },
    { description: 'logged-out visitors', actor: null }
  ])(
    'publishes the resolved status character limit to $description',
    async ({ actor }) => {
      mockGetActorFromSession.mockResolvedValue(actor as never)

      await renderLayout()

      expect(screen.getByTestId('instance-limits')).toHaveAttribute(
        'data-max',
        '1000'
      )
    }
  )

  it('publishes the resolved media attachment limit to the composer', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockGetAllServerSettings.mockResolvedValue([
      { key: 'posts.maxMediaAttachments', value: 7 }
    ])

    await renderLayout()

    expect(screen.getByTestId('instance-limits')).toHaveAttribute(
      'data-max-media-attachments',
      '7'
    )
  })

  it('wraps signed-in content in MobileNavigationProvider and hands the unread count to the drawer', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockGetNotificationsCount.mockResolvedValue(5)

    await renderLayout()

    const provider = screen.getByTestId('mobile-nav-provider')
    expect(provider).toContainElement(screen.getByTestId('mobile-nav'))
    // The count belongs to the drawer's Notifications row, not the menu
    // button, so it reaches the drawer and nothing else.
    expect(screen.getByTestId('mobile-nav')).toHaveAttribute('data-unread', '5')
  })

  it('keeps the count of both navs fresh for the profile shown', async () => {
    mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    mockGetNotificationsCount.mockResolvedValue(5)
    const before = Date.now()

    await renderLayout()

    // Counted up to the same limit as the refresh, so the two always agree.
    expect(mockGetNotificationsCount).toHaveBeenCalledWith(
      expect.objectContaining({ onlyUnread: true, limit: 1000 })
    )
    const provider = screen.getByTestId('unread-count')
    expect(provider).toContainElement(screen.getByTestId('sidebar'))
    expect(provider).toContainElement(screen.getByTestId('mobile-nav'))
    expect(provider).toHaveAttribute('data-actor-id', signedInActor.id)
    expect(provider).toHaveAttribute('data-count', '5')
    expect(Number(provider.dataset.renderedAt)).toBeGreaterThanOrEqual(before)
  })

  it('never asks for a count for logged-out visitors', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    await renderLayout()

    expect(screen.queryByTestId('unread-count')).not.toBeInTheDocument()
  })

  describe('for an account on a plan', () => {
    const DAY = 24 * 60 * 60 * 1000
    const lapsed = (days: number) => ({
      plan: 'shared',
      status: 'canceled',
      provider: 'stripe',
      billingInterval: 'month',
      lapsedAt: Date.now() - days * DAY
    })

    beforeEach(() => {
      mockGetActorFromSession.mockResolvedValue(signedInActor as never)
    })

    it('publishes how many profiles the plan includes', async () => {
      mockGetBillingSubscription.mockResolvedValue({
        ...lapsed(0),
        status: 'active',
        lapsedAt: null
      })
      await renderLayout()
      expect(screen.getByTestId('instance-limits')).toHaveAttribute(
        'data-max-profiles',
        '1'
      )
      expect(screen.queryByTestId('paused')).toBeNull()
    })

    it('publishes no such cap without a plan', async () => {
      await renderLayout()
      expect(screen.getByTestId('instance-limits')).toHaveAttribute(
        'data-max-profiles',
        'null'
      )
    })

    it('keeps the app while the account is only read-only', async () => {
      mockGetBillingSubscription.mockResolvedValue(lapsed(44))
      await renderLayout()
      expect(screen.getByTestId('sidebar')).toBeInTheDocument()
      expect(screen.queryByTestId('paused')).toBeNull()
    })

    it.each([
      [46, 'frozen'],
      [91, 'expired']
    ])('pauses the app %i days after the plan ended', async (days, access) => {
      mockGetBillingSubscription.mockResolvedValue(lapsed(days))
      await renderLayout()
      const paused = screen.getByTestId('paused')
      expect(paused).toHaveAttribute('data-access', access)
      expect(paused).toHaveAttribute('data-interval', 'month')
      expect(paused).toContainElement(screen.getByTestId('child'))
      expect(screen.queryByTestId('sidebar')).toBeNull()
      expect(screen.queryByTestId('mobile-nav')).toBeNull()
    })
  })
})
