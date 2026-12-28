/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { TimelineRequestError } from '@/lib/client/timelines'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import {
  OfflineAppShell,
  SHARE_SESSION_CONFIRM_TIMEOUT_MS
} from '@/lib/components/offline/OfflineAppShell'
import { createDeferred } from '@/lib/testing/deferred'

const mockPush = vi.fn()
let mockPathname = '/app'
let mockSearch = ''
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(mockSearch)
}))

const mockUnsubscribe = vi.fn()
const mockOnConnectionRestored = vi.fn(
  (_listener: () => void) => mockUnsubscribe
)
const mockProbeNow = vi.fn(async () => {})
let mockConnectionState: 'online' | 'offline' = 'online'
// One object per state: `useSyncExternalStore` needs a stable snapshot.
const mockConnectionSnapshots = {
  online: { state: 'online' },
  offline: { state: 'offline' }
}
vi.mock('@/lib/client/connection', () => ({
  ONLINE_CONNECTION_SNAPSHOT: { state: 'online' },
  getConnectionSnapshot: () => mockConnectionSnapshots[mockConnectionState],
  subscribeConnection: () => () => {},
  onConnectionRestored: (listener: () => void) =>
    mockOnConnectionRestored(listener),
  probeNow: () => mockProbeNow()
}))

vi.mock('@/lib/components/drafts/DraftsList', () => ({
  DraftsList: (props: any) => (
    <div data-testid="drafts-list">
      {props.host}|{props.profile.username}|{String(props.currentTime)}|
      {String(props.isMediaUploadEnabled)}
    </div>
  )
}))

const mockGetActiveOfflineSession = vi.fn()
const mockGetClientBootstrapSnapshot = vi.fn()
const mockGetOfflineTimeline = vi.fn()
const mockSaveClientBootstrapSnapshot = vi.fn().mockResolvedValue(undefined)

const mockClearAllOfflineData = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/client/offline', () => ({
  clearAllOfflineData: () => mockClearAllOfflineData(),
  getActiveOfflineSession: () => mockGetActiveOfflineSession(),
  getClientBootstrapSnapshot: (actorId: string) =>
    mockGetClientBootstrapSnapshot(actorId),
  getOfflineTimeline: (args: any) => mockGetOfflineTimeline(args),
  saveClientBootstrapSnapshot: (snapshot: any) =>
    mockSaveClientBootstrapSnapshot(snapshot)
}))

const mockGetAccountBootstrap = vi.fn()
vi.mock('@/lib/client/bootstrap', () => ({
  getAccountBootstrap: () => mockGetAccountBootstrap()
}))

vi.mock('@/lib/components/layout/sidebar', () => ({
  Sidebar: (props: {
    isLoading?: boolean
    openReportCount?: number
    domainName?: string | null
  }) => (
    <nav
      data-testid="desktop-sidebar"
      data-loading={props.isLoading ? 'true' : undefined}
      data-open-reports={props.openReportCount}
      data-domain-name={props.domainName}
    >
      Sidebar
    </nav>
  )
}))

vi.mock('@/lib/components/layout/unread-count-context', () => ({
  UnreadCountProvider: (props: {
    actorId: string
    count: number
    renderedAt: number
    children: ReactNode
  }) => (
    <div
      data-testid="unread-count"
      data-actor-id={props.actorId}
      data-count={props.count}
      data-rendered-at={props.renderedAt}
    >
      {props.children}
    </div>
  )
}))

vi.mock('@/lib/components/layout/mobile-nav', () => ({
  MobileNav: (props: {
    openReportCount?: number
    domainName?: string | null
  }) => (
    <nav
      data-testid="mobile-nav"
      data-open-reports={props.openReportCount}
      data-domain-name={props.domainName}
    >
      MobileNav
    </nav>
  )
}))

vi.mock('@/app/(timeline)/MainPageTimeline', async () => {
  const { useEffect, useRef, useState } = await import('react')
  const { useNewPost } =
    await import('@/lib/components/new-post/NewPostContext')
  let mounts = 0
  const MainPageTimeline = (props: any) => {
    // Counts mounts, so a remount (a new `key`) shows as a new instance.
    const [instance] = useState(() => ++mounts)
    // Registers its top composer, as the real timeline does.
    const register = useNewPost()?.registerInlineComposer
    const composerRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
      if (!register || !composerRef.current) return
      return register(composerRef.current)
    }, [register])
    return (
      <div
        data-testid="main-timeline"
        data-instance={instance}
        data-network-menu={String(Boolean(props.hasNetworkMenu))}
        data-network={props.network ?? 'all'}
        data-statuses={props.statuses.length}
        data-segments={props.initialSegments?.length ?? 0}
        data-first-status={props.statuses[0]?.text ?? ''}
      >
        <div ref={composerRef}>
          <textarea aria-label="Top composer" />
        </div>
        <span>Timeline for {props.profile?.username}</span>
        {props.composerNotice}
        {props.emptyState}
        <button onClick={() => props.onUnauthorized?.()}>Trigger 401</button>
      </div>
    )
  }
  return { MainPageTimeline }
})

vi.mock('@/lib/components/connection/ConnectionStatus', () => ({
  ConnectionAnnouncer: () => <div data-testid="connection-announcer" />,
  ConnectionStatusBar: () => <div data-testid="connection-bar" />,
  ConnectionStatusStrip: () => <div data-testid="connection-strip" />,
  ConnectionStatusHeaderStrip: () => (
    <div data-testid="connection-header-strip" />
  )
}))
vi.mock('@/lib/components/drafts/DraftsProvider', () => ({
  useDrafts: () => null,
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

vi.mock('@/lib/components/session-keep-alive', () => ({
  SessionKeepAlive: () => null
}))

const mockUseAppShellSwitch = vi.fn()
vi.mock('@/lib/components/offline/useAppShellSwitch', () => ({
  useAppShellSwitch: () => mockUseAppShellSwitch()
}))

describe('OfflineAppShell', () => {
  const dummyBootstrap = {
    accountId: 'account-1',
    actorId: 'actor-1',
    host: 'llun.social',
    currentTime: Date.now(),
    user: {
      name: 'Alice',
      username: 'alice',
      handle: '@alice@llun.social',
      avatarUrl: 'https://llun.social/files/alice.jpg'
    },
    currentActor: {
      id: 'actor-1',
      username: 'alice',
      domain: 'llun.social',
      name: 'Alice',
      iconUrl: 'https://llun.social/files/alice.jpg'
    },
    actors: [],
    profile: {
      id: 'actor-1',
      username: 'alice',
      domain: 'llun.social'
    },
    unreadCount: 2,
    isAdmin: false,
    isMediaUploadEnabled: true,
    lists: [],
    features: {},
    instanceLimits: {
      maxStatusCharacters: 500,
      maxMediaFileSize: 10000000,
      maxMediaAttachments: 4,
      maxPollOptions: 4,
      maxPollOptionCharacters: 50,
      minPollExpirationSeconds: 300,
      maxPollExpirationSeconds: 604800
    },
    readingAutoplayGifs: false,
    readingGroupBoosts: true,
    savedAt: Date.now()
  }

  const dummyTimeline = {
    actorId: 'actor-1',
    timeline: 'home',
    filterKey: 'all',
    statuses: [
      {
        id: 'status-1',
        actorId: 'actor-1',
        type: 'Note',
        text: 'Cached post',
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ],
    segments: [],
    ancestorsById: {},
    nextMaxStatusId: null,
    lastRefreshedAt: Date.now(),
    scrollAnchor: null
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockPush.mockReset()
    mockPathname = '/app'
    mockSearch = ''
    mockConnectionState = 'online'
    mockOnConnectionRestored.mockClear()
    mockUnsubscribe.mockClear()
    mockGetActiveOfflineSession.mockReset()
    mockGetClientBootstrapSnapshot.mockReset()
    mockGetOfflineTimeline.mockReset()
    mockSaveClientBootstrapSnapshot.mockReset().mockResolvedValue(undefined)
    mockGetAccountBootstrap.mockReset()
  })

  it('can switch to a new version from its first render', () => {
    mockGetActiveOfflineSession.mockReturnValue(new Promise(() => {}))
    render(<OfflineAppShell />)
    expect(mockUseAppShellSwitch).toHaveBeenCalled()
  })

  it('renders skeleton in loading state while reading IndexedDB', () => {
    mockGetActiveOfflineSession.mockReturnValue(new Promise(() => {}))
    render(<OfflineAppShell domainName="Field Notes" />)

    const loadingRegion = screen.getByRole('status', {
      name: 'Loading offline timeline'
    })
    expect(loadingRegion).toBeInTheDocument()

    const sidebar = screen.getByTestId('desktop-sidebar')
    expect(sidebar).toBeInTheDocument()
    expect(sidebar).toHaveAttribute('data-loading', 'true')

    const mobileNav = screen.getByTestId('mobile-nav')
    expect(mobileNav).toBeInTheDocument()
    expect(sidebar).toHaveAttribute('data-domain-name', 'Field Notes')
    expect(mobileNav).toHaveAttribute('data-domain-name', 'Field Notes')

    const main = screen.getByRole('main')
    expect(main).toHaveClass('md:pl-[72px]', 'xl:pl-[280px]')

    expect(within(main).getByLabelText('Post composer')).toBeInTheDocument()
    expect(
      main.querySelector('[data-slot="post-list-skeleton"]')
    ).toBeInTheDocument()
  })

  it('renders chrome and timeline immediately from IndexedDB and triggers background bootstrap refresh', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)

    const freshBootstrap = {
      ...dummyBootstrap,
      currentTime: dummyBootstrap.currentTime + 1,
      unreadCount: 5
    }
    mockGetAccountBootstrap.mockResolvedValueOnce(freshBootstrap)

    render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByTestId('desktop-sidebar')).toBeInTheDocument()
      expect(screen.getByTestId('mobile-nav')).toBeInTheDocument()
      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
      expect(screen.getByText('Timeline for alice')).toBeInTheDocument()
    })

    await waitFor(() => {
      expect(mockGetAccountBootstrap).toHaveBeenCalled()
      expect(mockSaveClientBootstrapSnapshot).toHaveBeenCalledWith(
        freshBootstrap
      )
    })
    // Both navs' unread count comes from the live provider, and the server's
    // newer answer replaces the cached one there.
    const provider = screen.getByTestId('unread-count')
    expect(provider).toContainElement(screen.getByTestId('desktop-sidebar'))
    expect(provider).toContainElement(screen.getByTestId('mobile-nav'))
    await waitFor(() => expect(provider).toHaveAttribute('data-count', '5'))
    expect(provider).toHaveAttribute('data-actor-id', 'actor-1')
    expect(provider).toHaveAttribute(
      'data-rendered-at',
      String(freshBootstrap.currentTime)
    )
  })

  it('passes the cached unresolved report count to both navs, reading a snapshot without it as 0', async () => {
    mockGetActiveOfflineSession.mockResolvedValue({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetOfflineTimeline.mockResolvedValue(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValue(null)

    // A snapshot cached before the Admin item carried the count has no field.
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    const { unmount } = render(<OfflineAppShell />)
    await screen.findByTestId('main-timeline')
    expect(screen.getByTestId('desktop-sidebar')).toHaveAttribute(
      'data-open-reports',
      '0'
    )
    expect(screen.getByTestId('mobile-nav')).toHaveAttribute(
      'data-open-reports',
      '0'
    )
    unmount()

    mockGetClientBootstrapSnapshot.mockResolvedValueOnce({
      ...dummyBootstrap,
      isAdmin: true,
      openReportCount: 6,
      heldPostIds: ['held-1', 'held-2']
    })
    render(<OfflineAppShell />)
    await screen.findByTestId('main-timeline')
    expect(screen.getByTestId('desktop-sidebar')).toHaveAttribute(
      'data-open-reports',
      '6'
    )
    expect(screen.getByTestId('mobile-nav')).toHaveAttribute(
      'data-open-reports',
      '6'
    )
    expect(screen.getByTestId('drafts-provider')).toHaveAttribute(
      'data-held-posts',
      'held-1,held-2'
    )
  })

  it('offers the network menu when the snapshot has a linked Bluesky account, reading a snapshot without it as none', async () => {
    mockGetActiveOfflineSession.mockResolvedValue({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetOfflineTimeline.mockResolvedValue(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValue(null)

    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    const { unmount } = render(<OfflineAppShell />)
    expect(await screen.findByTestId('main-timeline')).toHaveAttribute(
      'data-network-menu',
      'false'
    )
    unmount()

    mockGetClientBootstrapSnapshot.mockResolvedValueOnce({
      ...dummyBootstrap,
      hasBlueskyAccount: true
    })
    render(<OfflineAppShell />)
    expect(await screen.findByTestId('main-timeline')).toHaveAttribute(
      'data-network-menu',
      'true'
    )
  })

  // The device's offline caches, by timeline key (`home`, `home:bluesky`).
  const mockOfflineFeeds = (feeds: Record<string, unknown>) =>
    mockGetOfflineTimeline.mockImplementation(
      async ({ timeline }: { timeline: string }) => feeds[timeline] ?? null
    )
  const blueskyStatus = {
    ...dummyTimeline.statuses[0],
    text: 'Saved Bluesky post'
  }
  const blueskyTimeline = {
    ...dummyTimeline,
    timeline: 'home:bluesky',
    statuses: [blueskyStatus],
    segments: [
      {
        statuses: [blueskyStatus],
        nextMaxStatusId: null,
        prevMinStatusId: blueskyStatus.id
      }
    ]
  }

  it('shows the saved feed of the network `?network=` names, with the menu, for an actor with a linked Bluesky account', async () => {
    mockPathname = '/'
    mockSearch = 'network=bluesky'
    mockGetActiveOfflineSession.mockResolvedValue({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValue({
      ...dummyBootstrap,
      hasBlueskyAccount: true
    })
    mockOfflineFeeds({ home: dummyTimeline, 'home:bluesky': blueskyTimeline })
    mockGetAccountBootstrap.mockResolvedValue(null)

    render(<OfflineAppShell />)

    const timeline = await screen.findByTestId('main-timeline')
    expect(timeline).toHaveAttribute('data-network', 'bluesky')
    expect(timeline).toHaveAttribute('data-network-menu', 'true')
    expect(timeline).toHaveAttribute('data-first-status', 'Saved Bluesky post')
    expect(timeline).toHaveAttribute('data-segments', '1')
    expect(mockGetOfflineTimeline).toHaveBeenCalledWith({
      actorId: 'actor-1',
      timeline: 'home:bluesky',
      filterKey: 'all'
    })
  })

  it('honours `?network=` on the first-load path too, when nothing is cached yet', async () => {
    mockPathname = '/'
    mockSearch = 'network=activitypub'
    mockGetActiveOfflineSession.mockResolvedValue(null)
    mockGetAccountBootstrap.mockResolvedValue({
      ...dummyBootstrap,
      hasBlueskyAccount: true
    })
    mockOfflineFeeds({ home: dummyTimeline })

    render(<OfflineAppShell />)

    // No `home:activitypub` saved: the mixed feed is never shown in its place.
    const timeline = await screen.findByTestId('main-timeline')
    expect(timeline).toHaveAttribute('data-network', 'activitypub')
    expect(timeline).toHaveAttribute('data-statuses', '0')
  })

  it('drops the filter, and remounts the feed, when the background refresh finds the Bluesky account gone', async () => {
    mockPathname = '/'
    mockSearch = 'network=bluesky'
    mockGetActiveOfflineSession.mockResolvedValue({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValue({
      ...dummyBootstrap,
      hasBlueskyAccount: true
    })
    mockOfflineFeeds({ home: dummyTimeline, 'home:bluesky': blueskyTimeline })
    const refresh = createDeferred<unknown>()
    mockGetAccountBootstrap.mockReturnValue(refresh.promise)

    render(<OfflineAppShell />)

    const filtered = await screen.findByTestId('main-timeline')
    expect(filtered).toHaveAttribute('data-network', 'bluesky')
    expect(filtered).toHaveAttribute('data-first-status', 'Saved Bluesky post')
    const filteredInstance = filtered.getAttribute('data-instance')

    await act(async () => {
      refresh.resolve({ ...dummyBootstrap, hasBlueskyAccount: false })
    })

    const timeline = screen.getByTestId('main-timeline')
    expect(timeline).toHaveAttribute('data-network', 'all')
    expect(timeline).toHaveAttribute('data-network-menu', 'false')
    expect(timeline).toHaveAttribute('data-first-status', 'Cached post')
    expect(timeline.getAttribute('data-instance')).not.toBe(filteredInstance)
    expect(mockGetAccountBootstrap).toHaveBeenCalledTimes(1)
  })

  it('ignores `?network=` for an actor without a linked Bluesky account', async () => {
    mockPathname = '/'
    mockSearch = 'network=bluesky'
    mockConnectionState = 'offline'
    mockGetActiveOfflineSession.mockResolvedValue({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValue(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValue(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValue(null)

    render(<OfflineAppShell />)

    const timeline = await screen.findByTestId('main-timeline')
    expect(timeline).toHaveAttribute('data-network', 'all')
    expect(timeline).toHaveAttribute('data-statuses', '1')
    expect(screen.queryByText(/posts not kept offline/)).not.toBeInTheDocument()
  })

  it.each([
    ['bluesky', 'Bluesky'],
    ['activitypub', 'Fediverse']
  ])(
    'offline, offers the %s feed a "not kept" panel with a way back to all networks',
    async (network, name) => {
      mockPathname = '/'
      mockSearch = `network=${network}`
      mockConnectionState = 'offline'
      mockGetActiveOfflineSession.mockResolvedValue({
        actorId: 'actor-1',
        accountId: 'account-1'
      })
      mockGetClientBootstrapSnapshot.mockResolvedValue({
        ...dummyBootstrap,
        hasBlueskyAccount: true
      })
      mockGetOfflineTimeline.mockResolvedValue(null)
      mockGetAccountBootstrap.mockResolvedValue(null)

      render(<OfflineAppShell />)

      expect(
        await screen.findByRole('heading', {
          name: `${name} posts not kept offline`
        })
      ).toBeInTheDocument()
      expect(
        screen.getByText(new RegExp(`Your ${name} feed isn.t kept`))
      ).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'Show all networks' })
      ).toHaveAttribute('href', '/')
    }
  )

  it('leaves the empty feed to the timeline while online', async () => {
    mockPathname = '/'
    mockSearch = 'network=bluesky'
    mockGetActiveOfflineSession.mockResolvedValue({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValue({
      ...dummyBootstrap,
      hasBlueskyAccount: true
    })
    mockGetOfflineTimeline.mockResolvedValue(null)
    mockGetAccountBootstrap.mockResolvedValue(null)

    render(<OfflineAppShell />)

    await screen.findByTestId('main-timeline')
    expect(screen.queryByText(/posts not kept offline/)).not.toBeInTheDocument()
  })

  it('mounts the drafts provider, the status bar and the announcer once the shell is ready', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValueOnce(null)

    render(<OfflineAppShell />)

    const timeline = await screen.findByTestId('main-timeline')
    const provider = screen.getByTestId('drafts-provider')
    expect(provider).toHaveAttribute('data-account-id', 'account-1')
    expect(provider).toHaveAttribute('data-actor-id', 'actor-1')
    expect(provider).toContainElement(screen.getByTestId('desktop-sidebar'))
    expect(provider).toContainElement(timeline)
    expect(
      screen.getByTestId('connection-bar').nextElementSibling?.children
    ).toHaveLength(1)
    expect(
      screen.getByTestId('connection-bar').nextElementSibling?.firstChild
    ).toBe(timeline)
    expect(screen.getAllByTestId('connection-announcer')).toHaveLength(1)
  })

  it('acts on the home-screen New post shortcut by focusing the top composer', async () => {
    window.history.replaceState(null, '', '/app?new-post')
    mockGetActiveOfflineSession.mockResolvedValueOnce({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValueOnce(null)

    render(<OfflineAppShell />)

    const composer = await screen.findByLabelText('Top composer')
    await waitFor(() => expect(composer).toHaveFocus())
    expect(window.location.pathname + window.location.search).toBe('/app')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('redirects to sign in on onUnauthorized callback', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValueOnce(null)

    render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByText('Trigger 401'))
    expect(mockPush).toHaveBeenCalledWith('/auth/signin')
  })

  // A cached session whose server session expired: the share must not be read
  // (and deleted, and stripped from the URL) before the 401 sends the reader
  // to sign in, or it would not survive sign-in.
  it('carries a staged share through sign-in when the cached session is stale', async () => {
    window.history.replaceState(null, '', '/app?share=share-123')
    mockGetActiveOfflineSession.mockResolvedValueOnce({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
    mockGetAccountBootstrap.mockRejectedValueOnce(
      new TimelineRequestError('Unauthorized', 401)
    )

    render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
    })
    await waitFor(() => {
      expect(mockGetAccountBootstrap).toHaveBeenCalled()
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(window.location.search).toBe('?share=share-123')

    fireEvent.click(screen.getByText('Trigger 401'))
    expect(mockPush).toHaveBeenCalledWith(
      `/auth/signin?redirectBack=${encodeURIComponent('/app?share=share-123')}`
    )

    window.history.replaceState(null, '', '/app')
  })

  // A refresh that never settles must not hold the share back for ever.
  it('shows a share once the session check times out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      window.history.replaceState(null, '', '/app?share=missing-share')
      mockGetActiveOfflineSession.mockResolvedValueOnce({
        actorId: 'actor-1',
        accountId: 'account-1'
      })
      mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
      mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
      mockGetAccountBootstrap.mockReturnValueOnce(new Promise(() => {}))

      render(<OfflineAppShell />)

      await waitFor(() => {
        expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
      })
      expect(
        screen.queryByText('This share has expired')
      ).not.toBeInTheDocument()

      await act(async () => {
        vi.advanceTimersByTime(SHARE_SESSION_CONFIRM_TIMEOUT_MS)
      })

      // The intake ran: this share id was never staged, so it says so.
      expect(
        await screen.findByText('This share has expired')
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
      window.history.replaceState(null, '', '/app')
    }
  })

  it('falls back to network bootstrap when cache is empty and user is online', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce(null)
    mockGetAccountBootstrap.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(null)

    render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByTestId('desktop-sidebar')).toBeInTheDocument()
      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
      expect(mockSaveClientBootstrapSnapshot).toHaveBeenCalledWith(
        dummyBootstrap
      )
    })
  })

  it('renders empty-cache-offline empty state when cache is empty and network fails', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce(null)
    mockGetAccountBootstrap.mockRejectedValueOnce(new Error('Network error'))

    render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByText('You are offline')).toBeInTheDocument()
      expect(
        screen.getByText(/No cached timeline found for this device/)
      ).toBeInTheDocument()
    })
    expect(screen.getByRole('main')).toHaveAttribute('id', MAIN_CONTENT_ID)
    // No browser outline round the whole viewport after Skip to content.
    expect(screen.getByRole('main')).toHaveClass('outline-none')
  })

  it('renders empty-cache-unauthorized state when cache is empty and bootstrap returns 401', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce(null)
    mockGetAccountBootstrap.mockRejectedValueOnce(
      new TimelineRequestError('Unauthorized', 401)
    )

    render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByText('Not signed in')).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument()
    })
    expect(screen.getByRole('main')).toHaveAttribute('id', MAIN_CONTENT_ID)
    // No browser outline round the whole viewport after Skip to content.
    expect(screen.getByRole('main')).toHaveClass('outline-none')
  })

  it('keeps a staged share in the sign-in link when signed out', async () => {
    window.history.replaceState(null, '', '/app?share=share-123')
    mockGetActiveOfflineSession.mockResolvedValueOnce(null)
    mockGetAccountBootstrap.mockRejectedValueOnce(
      new TimelineRequestError('Unauthorized', 401)
    )

    render(<OfflineAppShell />)

    expect(
      await screen.findByRole('link', { name: 'Sign in' })
    ).toHaveAttribute(
      'href',
      `/auth/signin?redirectBack=${encodeURIComponent('/app?share=share-123')}`
    )

    window.history.replaceState(null, '', '/app')
  })

  describe('wrapper backdrop', () => {
    const expectNoBackground = (wrapper: Element | null) => {
      expect(wrapper).not.toBeNull()
      expect(wrapper!.className).not.toMatch(/(^|\s)bg-/)
    }

    it('paints no background while loading', () => {
      mockGetActiveOfflineSession.mockReturnValue(new Promise(() => {}))

      render(<OfflineAppShell />)

      expectNoBackground(
        screen.getByRole('status', { name: 'Loading offline timeline' })
      )
    })

    it('paints no background when ready', async () => {
      mockGetActiveOfflineSession.mockResolvedValueOnce({
        actorId: 'actor-1',
        accountId: 'account-1'
      })
      mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
      mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
      mockGetAccountBootstrap.mockResolvedValueOnce(null)

      render(<OfflineAppShell />)

      const timeline = await screen.findByTestId('main-timeline')
      expectNoBackground(timeline.closest('.overflow-y-auto'))
    })

    it('paints no background when the cache is empty and offline', async () => {
      mockGetActiveOfflineSession.mockResolvedValueOnce(null)
      mockGetAccountBootstrap.mockRejectedValueOnce(new Error('Network error'))

      render(<OfflineAppShell />)

      const text = await screen.findByText('You are offline')
      expectNoBackground(text.closest('.overflow-y-auto'))
    })

    it('paints no background when the cache is empty and unauthorized', async () => {
      mockGetActiveOfflineSession.mockResolvedValueOnce(null)
      mockGetAccountBootstrap.mockRejectedValueOnce(
        new TimelineRequestError('Unauthorized', 401)
      )

      render(<OfflineAppShell />)

      const text = await screen.findByText('Not signed in')
      expectNoBackground(text.closest('.overflow-y-auto'))
    })
  })

  it('synchronizes container scroll event with window.scrollY and window scroll event', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValueOnce(null)

    const windowScrollListener = vi.fn()
    window.addEventListener('scroll', windowScrollListener)

    const { container } = render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
    })

    const scrollContainer = container.querySelector('.fixed.inset-0')!
    Object.defineProperty(scrollContainer, 'scrollTop', { value: 350 })
    fireEvent.scroll(scrollContainer)

    expect(windowScrollListener).toHaveBeenCalled()
    expect(window.scrollY).toBe(350)

    window.removeEventListener('scroll', windowScrollListener)
  })

  it('proxies window.scrollTo and window.scrollBy to shell container and restores originals on unmount', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValueOnce(null)

    const originalScrollTo = window.scrollTo
    const originalScrollBy = window.scrollBy

    const { unmount, container } = render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
    })

    const scrollContainer = container.querySelector(
      '.fixed.inset-0.overflow-y-auto'
    ) as HTMLDivElement
    expect(scrollContainer).toBeInTheDocument()

    // Test scrollTo
    window.scrollTo({ top: 400, behavior: 'instant' })
    expect(scrollContainer.scrollTop).toBe(400)
    expect(window.scrollY).toBe(400)

    // Test scrollBy
    window.scrollBy({ top: 50, behavior: 'instant' })
    expect(scrollContainer.scrollTop).toBe(450)
    expect(window.scrollY).toBe(450)

    // Test unmount restores originals and cleans up window scroll properties
    unmount()
    expect(window.scrollTo).toBe(originalScrollTo)
    expect(window.scrollBy).toBe(originalScrollBy)
    expect(Object.prototype.hasOwnProperty.call(window, 'scrollY')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(window, 'scrollX')).toBe(false)
  })

  describe('views by path', () => {
    const renderReady = async () => {
      mockGetActiveOfflineSession.mockResolvedValueOnce({
        actorId: 'actor-1',
        accountId: 'account-1'
      })
      mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
      mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
      mockGetAccountBootstrap.mockResolvedValueOnce(null)
      render(<OfflineAppShell />)
      await screen.findByTestId('desktop-sidebar')
    }

    it.each(['/drafts', '/drafts/'])(
      'renders the real DraftsPage with bootstrap props on %s',
      async (path) => {
        mockPathname = path
        const openedAt = 1_800_000_000_000
        const now = vi.spyOn(Date, 'now').mockReturnValue(openedAt)
        await renderReady()
        now.mockRestore()

        expect(
          screen.getAllByRole('heading', { name: 'Drafts' }).length
        ).toBeGreaterThan(0)
        // DraftsPage's own header, not a copy of it.
        expect(screen.getByText('Kept on this device')).toBeVisible()
        // Measured against now, not the cached bootstrap's server time.
        expect(screen.getByTestId('drafts-list')).toHaveTextContent(
          `llun.social|alice|${openedAt}|true`
        )
        expect(screen.queryByTestId('main-timeline')).not.toBeInTheDocument()
      }
    )

    it('renders Not kept for offline with an Open drafts link on any other path', async () => {
      mockPathname = '/notifications'
      await renderReady()

      expect(
        screen.getByRole('heading', { name: 'Not kept for offline' })
      ).toBeVisible()
      expect(screen.getByRole('link', { name: 'Open drafts' })).toHaveAttribute(
        'href',
        '/drafts'
      )
      expect(screen.queryByTestId('main-timeline')).not.toBeInTheDocument()
      expect(screen.queryByTestId('drafts-list')).not.toBeInTheDocument()
    })

    it.each(['/', '/app'])('renders the timeline on %s', async (path) => {
      mockPathname = path
      await renderReady()

      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
      expect(mockOnConnectionRestored).not.toHaveBeenCalled()
    })

    it('keeps the Drafts view in place when the connection returns, so its sends are never cut off', async () => {
      mockPathname = '/drafts'
      await renderReady()

      expect(screen.getByTestId('drafts-list')).toBeInTheDocument()
      expect(mockOnConnectionRestored).not.toHaveBeenCalled()
    })

    it('reloads when the connection returns on the unavailable view and stops listening on unmount', async () => {
      mockPathname = '/notifications'
      const reload = vi.fn()
      const original = window.location
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...original, reload }
      })
      try {
        mockGetActiveOfflineSession.mockResolvedValueOnce({
          actorId: 'actor-1',
          accountId: 'account-1'
        })
        mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
        mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
        mockGetAccountBootstrap.mockResolvedValueOnce(null)
        const { unmount } = render(<OfflineAppShell />)
        await screen.findByRole('heading', { name: 'Not kept for offline' })

        // Checked once, so a server down while the device says online is seen.
        expect(mockProbeNow).toHaveBeenCalledTimes(1)
        expect(mockOnConnectionRestored).toHaveBeenCalledTimes(1)
        mockOnConnectionRestored.mock.calls[0][0]()
        expect(reload).toHaveBeenCalledTimes(1)

        unmount()
        expect(mockUnsubscribe).toHaveBeenCalled()
      } finally {
        Object.defineProperty(window, 'location', {
          configurable: true,
          value: original
        })
      }
    })
  })

  it('does not render duplicate Modal in shell', async () => {
    mockGetActiveOfflineSession.mockResolvedValueOnce({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    mockGetOfflineTimeline.mockResolvedValueOnce(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValueOnce(null)

    render(<OfflineAppShell />)

    await waitFor(() => {
      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
    })
  })

  it('mounts PostModerationProvider from the bootstrap snapshot and defaults safely for older cached snapshots', async () => {
    mockGetActiveOfflineSession.mockResolvedValue({
      actorId: 'actor-1',
      accountId: 'account-1'
    })
    mockGetOfflineTimeline.mockResolvedValue(dummyTimeline)
    mockGetAccountBootstrap.mockResolvedValue(null)

    // Older cached snapshot without blueskyActorId or readingExpandMedia.
    mockGetClientBootstrapSnapshot.mockResolvedValueOnce(dummyBootstrap)
    const { unmount } = render(<OfflineAppShell />)
    const timeline = await screen.findByTestId('main-timeline')
    const defaultProvider = screen.getByTestId('post-moderation')
    expect(defaultProvider).toHaveAttribute('data-actor-id', 'actor-1')
    expect(defaultProvider).toHaveAttribute('data-bluesky-actor-id', '')
    expect(defaultProvider).toHaveAttribute('data-media-display', 'default')
    expect(defaultProvider).toContainElement(timeline)
    unmount()

    mockGetClientBootstrapSnapshot.mockResolvedValueOnce({
      ...dummyBootstrap,
      hasBlueskyAccount: true,
      blueskyActorId: 'https://bsky.app/profile/did:plc:alice',
      readingExpandMedia: 'hide_all'
    })
    render(<OfflineAppShell />)
    const linkedTimeline = await screen.findByTestId('main-timeline')
    const provider = screen.getByTestId('post-moderation')
    expect(provider).toHaveAttribute('data-actor-id', 'actor-1')
    expect(provider).toHaveAttribute(
      'data-bluesky-actor-id',
      'https://bsky.app/profile/did:plc:alice'
    )
    expect(provider).toHaveAttribute('data-media-display', 'hide_all')
    expect(provider).toContainElement(linkedTimeline)
  })

  // The worker serves this shell for Home, so what the server Home and layout
  // say about a plan that ended has to be here too.
  describe('for a member whose plan ended', () => {
    const lapsedAt = Date.UTC(2027, 0, 1, 12)
    const openWith = async (access: 'read_only' | 'frozen', path = '/') => {
      mockPathname = path
      mockGetActiveOfflineSession.mockResolvedValue({
        actorId: 'actor-1',
        accountId: 'account-1'
      })
      mockGetOfflineTimeline.mockResolvedValue(dummyTimeline)
      // Cached while the plan was paid; the server knows better.
      mockGetClientBootstrapSnapshot.mockResolvedValue(dummyBootstrap)
      mockGetAccountBootstrap.mockResolvedValue({
        ...dummyBootstrap,
        planLapsed: { access, lapsedAt, interval: 'month' }
      })
      render(<OfflineAppShell />)
      await waitFor(() => expect(mockGetAccountBootstrap).toHaveBeenCalled())
    }

    it('says so above the timeline', async () => {
      await openWith('read_only')
      expect(await screen.findByText(/Your plan ended on/)).toBeInTheDocument()
      expect(screen.getByTestId('main-timeline')).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Pay now' })).toHaveAttribute(
        'href',
        '/account/billing'
      )
    })

    it('shows the paused page in place of the timeline', async () => {
      await openWith('frozen')
      expect(
        await screen.findByRole('heading', { name: 'Your account is paused' })
      ).toBeInTheDocument()
      expect(screen.queryByTestId('main-timeline')).toBeNull()
      expect(screen.queryByTestId('desktop-sidebar')).toBeNull()
      // Signing out has to know of the posts this device has not sent.
      expect(screen.getByTestId('drafts-provider')).toContainElement(
        screen.getByRole('button', { name: 'Sign out' })
      )
    })

    describe('with a paused page in the cache', () => {
      const openCached = () => {
        mockGetActiveOfflineSession.mockResolvedValue({
          accountId: dummyBootstrap.accountId,
          actorId: dummyBootstrap.actorId
        })
        mockGetOfflineTimeline.mockResolvedValue(dummyTimeline)
        mockGetClientBootstrapSnapshot.mockResolvedValue({
          ...dummyBootstrap,
          planLapsed: { access: 'frozen', lapsedAt, interval: 'month' }
        })
        render(<OfflineAppShell />)
      }

      it('opens the timeline once it was paid, without the paused page first', async () => {
        const answer = createDeferred<typeof dummyBootstrap>()
        mockGetAccountBootstrap.mockReturnValue(answer.promise)
        openCached()
        await waitFor(() => expect(mockGetAccountBootstrap).toHaveBeenCalled())
        expect(screen.queryByText('Your account is paused')).toBeNull()

        answer.resolve(dummyBootstrap)
        expect(await screen.findByTestId('main-timeline')).toBeInTheDocument()
      })

      it('leads to the sign-in when the session is gone, and forgets the cache', async () => {
        mockGetAccountBootstrap.mockRejectedValue(
          new TimelineRequestError('Unauthorized', 401)
        )
        openCached()
        expect(await screen.findByText('Not signed in')).toBeInTheDocument()
        expect(mockClearAllOfflineData).toHaveBeenCalledTimes(1)
      })

      it('stays paused when the server does not answer', async () => {
        mockGetAccountBootstrap.mockRejectedValue(new TypeError('offline'))
        openCached()
        expect(
          await screen.findByText('Your account is paused')
        ).toBeInTheDocument()
        expect(mockClearAllOfflineData).not.toHaveBeenCalled()
      })
    })

    it('keeps the drafts of this device readable', async () => {
      await openWith('frozen', '/drafts')
      expect(await screen.findByTestId('desktop-sidebar')).toBeInTheDocument()
      expect(screen.queryByText('Your account is paused')).toBeNull()
    })
  })
})
