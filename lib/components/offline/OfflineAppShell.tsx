'use client'

import { CloudOff, UserX, WifiOff } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  type UIEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'

import { TimelineLoading } from '@/app/(timeline)/(home)/loading'
import { MainPageTimeline } from '@/app/(timeline)/MainPageTimeline'
import { PausedAccount } from '@/app/(timeline)/PausedAccount'
import {
  PendingProfileNavigationProvider,
  PendingProfileOverlay
} from '@/app/(timeline)/PendingProfileNavigation'
import { DraftsPage } from '@/app/(timeline)/drafts/DraftsPage'
import { getAccountBootstrap } from '@/lib/client/bootstrap'
import { onConnectionRestored, probeNow } from '@/lib/client/connection'
import {
  type ClientBootstrapSnapshot,
  type HydratedOfflineTimeline,
  clearAllOfflineData,
  getActiveOfflineSession,
  getClientBootstrapSnapshot,
  getOfflineTimeline,
  saveClientBootstrapSnapshot
} from '@/lib/client/offline'
import {
  SHARE_PARAM,
  type ShareTargetSeed
} from '@/lib/client/share-target/useShareTargetIntake'
import { TimelineRequestError } from '@/lib/client/timelines'
import { PlanLapsedNotice } from '@/lib/components/billing/PlanLapsedNotice'
import {
  ConnectionAnnouncer,
  ConnectionStatusBar
} from '@/lib/components/connection/ConnectionStatus'
import { DraftsProvider } from '@/lib/components/drafts/DraftsProvider'
// Loaded on demand elsewhere, but the worker keeps only the files `/app` names,
// so the shell has the saved note and the photo viewer from the start.
import '@/lib/components/drafts/SavedToDraftsNote'
import { InstanceLimitsProvider } from '@/lib/components/instance-limits'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { MobileNav } from '@/lib/components/layout/mobile-nav'
import { MobileNavigationProvider } from '@/lib/components/layout/mobile-navigation-context'
import { NavPreferencesProvider } from '@/lib/components/layout/nav-preferences-context'
import { Sidebar } from '@/lib/components/layout/sidebar'
import { UnreadCountProvider } from '@/lib/components/layout/unread-count-context'
import '@/lib/components/medias-modal/medias-modal'
import { NETWORK_LABELS } from '@/lib/components/network-labels'
import { NewPostProvider } from '@/lib/components/new-post/NewPostProvider'
import { useAppShellSwitch } from '@/lib/components/offline/useAppShellSwitch'
import { PageHeader } from '@/lib/components/page-header'
import { PlaybackPreferencesProvider } from '@/lib/components/preferences/PlaybackPreferencesContext'
import { PostModerationProvider } from '@/lib/components/preferences/PostModerationContext'
import { SessionKeepAlive } from '@/lib/components/session-keep-alive'
import { ShareTargetIntake } from '@/lib/components/share-target/ShareTargetIntake'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Button } from '@/lib/components/ui/button'
import { useConnectionStatus } from '@/lib/hooks/useConnectionStatus'
import { isPausedAccess } from '@/lib/services/billing/access'
import {
  homeOfflineTimelineKey,
  parseTimelineNetwork
} from '@/lib/services/timelines/types'
import { cn } from '@/lib/utils'
import { isRealAvatar } from '@/lib/utils/isRealAvatar'

interface ReadyState {
  status: 'ready'
  bootstrap: ClientBootstrapSnapshot
  timeline: HydratedOfflineTimeline | null
  /** The `?network=` feed's own cache, when the address names one. */
  filteredTimeline: HydratedOfflineTimeline | null
}

type ShellState =
  | { status: 'loading' }
  | ReadyState
  | { status: 'empty-cache-offline' }
  | { status: 'empty-cache-unauthorized' }

const isPaused = ({ planLapsed }: ClientBootstrapSnapshot): boolean =>
  Boolean(planLapsed && isPausedAccess(planLapsed.access))

type ShellView = 'timeline' | 'drafts' | 'unavailable'

const getShellView = (pathname: string | null): ShellView => {
  if (pathname === '/' || pathname === '/app') return 'timeline'
  // The worker serves this shell for both forms when offline.
  if (pathname === '/drafts' || pathname === '/drafts/') return 'drafts'
  return 'unavailable'
}

// How long a share waits for the background bootstrap refresh to confirm the
// cached session before it is shown anyway (as offline).
export const SHARE_SESSION_CONFIRM_TIMEOUT_MS = 8_000

interface Props {
  /** The brand mark of the paused-account page. */
  logoSrc?: string
  /** The visited domain's own name, beside the logo (see `Logo`). */
  domainName?: string | null
}

export function OfflineAppShell({ logoSrc, domainName }: Props = {}) {
  const router = useRouter()
  useAppShellSwitch()
  const view = getShellView(usePathname())
  // The worker serves this shell for `/?network=` too (offline only).
  const requestedNetwork = parseTimelineNetwork(
    useSearchParams()?.get('network')
  )
  const connection = useConnectionStatus()
  // The Drafts page measures "Queued … ago" against now: posts queued offline
  // are newer than the cached bootstrap's server time.
  const [openedAt] = useState(() => Date.now())
  const [shellState, setShellState] = useState<ShellState>({
    status: 'loading'
  })
  // Files a Web Share Target handed over, for the top composer.
  const [shareSeed, setShareSeed] = useState<ShareTargetSeed | null>(null)
  // A share is read (and deleted) only once the server has confirmed the
  // session. A cached session can be stale: reading the share first would
  // consume it, and strip `?share=` from the URL, before the 401 sends the
  // reader to sign in, so the share would not survive it. Waiting also lets
  // the fresh bootstrap's new `profile` reset the composer before the seed
  // lands, not after.
  const [sessionConfirmed, setSessionConfirmed] = useState(false)

  useEffect(() => {
    let mounted = true

    // Both feeds the address may need, read once (the shell is a full page
    // load per address), since the bootstrap refresh can still turn the
    // filter on or off. A filtered Home handed no posts would leave
    // `MainPageTimeline` to read its cache after a failed refresh had already
    // drawn the "not kept" panel.
    const loadFeeds = async (actorId: string) => ({
      timeline: await getOfflineTimeline({
        actorId,
        timeline: 'home',
        filterKey: 'all'
      }),
      filteredTimeline: requestedNetwork
        ? await getOfflineTimeline({
            actorId,
            timeline: homeOfflineTimelineKey(requestedNetwork),
            filterKey: 'all'
          })
        : null
    })

    // The cached session at once, and the server's answer over it.
    const showCached = (cached: ReadyState) => {
      setShellState(cached)
      // A refresh that never settles (a connection that accepts and
      // then stalls) must not hold a share back for ever: past the
      // timeout the cached session is taken, as offline. The staged
      // share is only used once the reader confirms it, so a 401 that
      // lands later still finds it, and `?share=` still in the URL.
      const confirmTimer = setTimeout(() => {
        if (mounted) setSessionConfirmed(true)
      }, SHARE_SESSION_CONFIRM_TIMEOUT_MS)
      void (async () => {
        try {
          const fresh = await getAccountBootstrap<ClientBootstrapSnapshot>()
          clearTimeout(confirmTimer)
          if (fresh && mounted) {
            await saveClientBootstrapSnapshot(fresh)
            setShellState((prev) =>
              prev.status === 'ready' ? { ...prev, bootstrap: fresh } : prev
            )
          }
          if (mounted) setSessionConfirmed(true)
        } catch (error) {
          clearTimeout(confirmTimer)
          // Background refresh error ignored. Offline, the cached
          // session is all there is, so a share is still taken.
          const unauthorized =
            error instanceof TimelineRequestError &&
            (error.status === 401 || error.status === 403)
          if (mounted && !unauthorized) setSessionConfirmed(true)
        }
      })()
    }

    async function init() {
      // Shown only when the server does not answer.
      let paused: ReadyState | null = null
      try {
        const session = await getActiveOfflineSession()
        if (session?.actorId) {
          const cachedBootstrap = await getClientBootstrapSnapshot(
            session.actorId
          )
          if (cachedBootstrap) {
            const feeds = await loadFeeds(session.actorId)

            if (!mounted) return
            const cached: ReadyState = {
              status: 'ready',
              bootstrap: cachedBootstrap,
              ...feeds
            }
            // The plan may have been paid since, or the account deleted, and
            // the paused page has no timeline to notice a session that ended:
            // the server is asked first.
            if (!isPaused(cachedBootstrap)) {
              showCached(cached)
              return
            }
            paused = cached
          }
        }
      } catch {
        // Fall through to network attempt
      }

      try {
        const fresh = await getAccountBootstrap<ClientBootstrapSnapshot>()
        if (!mounted) return
        if (fresh) {
          await saveClientBootstrapSnapshot(fresh)
          const feeds = await loadFeeds(fresh.actorId)
          if (!mounted) return
          setShellState({
            status: 'ready',
            bootstrap: fresh,
            ...feeds
          })
          setSessionConfirmed(true)
          return
        }
      } catch (error) {
        if (!mounted) return
        if (
          error instanceof TimelineRequestError &&
          (error.status === 401 || error.status === 403)
        ) {
          // Or the paused page comes back on every load.
          if (paused) await clearAllOfflineData().catch(() => undefined)
          if (mounted) setShellState({ status: 'empty-cache-unauthorized' })
          return
        }
      }

      if (mounted) {
        setShellState(paused ?? { status: 'empty-cache-offline' })
      }
    }

    void init()

    return () => {
      mounted = false
    }
  }, [])

  // The shell stands in for a route it cannot draw: once back online, load the
  // real page over it. The timeline and Drafts views are drawn here in full
  // (Drafts from this device), so they stay put and send the queue; a reload
  // there would only cut off a send it had started.
  useEffect(() => {
    if (view !== 'unavailable') return
    const stop = onConnectionRestored(() => window.location.reload())
    // The store starts out online, so a server that is down while the device
    // says online would never be noticed, nor its return: check once.
    void probeNow()
    return stop
  }, [view])

  // A share that arrives while signed out must survive sign-in: the staged
  // files stay on the device for 24 h, and `resolveSignInRedirect` honours the
  // `redirectBack` that brings the reader back to `/app?share=<id>`.
  const signInPath = useCallback(() => {
    if (typeof window === 'undefined') return '/auth/signin'
    const share = new URLSearchParams(window.location.search).get(SHARE_PARAM)
    if (!share) return '/auth/signin'
    return `/auth/signin?redirectBack=${encodeURIComponent(`/app?share=${encodeURIComponent(share)}`)}`
  }, [])

  const handleUnauthorized = useCallback(() => {
    router.push(signInPath())
  }, [router, signInPath])

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return

    const originalScrollTo = window.scrollTo
    const originalScrollBy = window.scrollBy

    window.scrollTo = ((...args: unknown[]) => {
      const container = scrollContainerRef.current
      if (container) {
        if (typeof args[0] === 'object' && args[0] !== null) {
          const opts = args[0] as ScrollToOptions
          const top =
            typeof opts.top === 'number' ? opts.top : container.scrollTop
          const left =
            typeof opts.left === 'number' ? opts.left : container.scrollLeft
          if (typeof container.scrollTo === 'function') {
            container.scrollTo(opts)
          } else {
            container.scrollTop = top
            container.scrollLeft = left
          }
        } else {
          const left =
            typeof args[0] === 'number' ? args[0] : container.scrollLeft
          const top =
            typeof args[1] === 'number' ? args[1] : container.scrollTop
          if (typeof container.scrollTo === 'function') {
            container.scrollTo(left, top)
          } else {
            container.scrollLeft = left
            container.scrollTop = top
          }
        }
        try {
          Object.defineProperty(window, 'scrollY', {
            value: container.scrollTop,
            configurable: true
          })
          Object.defineProperty(window, 'scrollX', {
            value: container.scrollLeft,
            configurable: true
          })
          window.dispatchEvent(new Event('scroll'))
        } catch {
          // safe ignore
        }
      } else {
        originalScrollTo.apply(window, args as [number, number])
      }
    }) as typeof window.scrollTo

    window.scrollBy = ((...args: unknown[]) => {
      const container = scrollContainerRef.current
      if (container) {
        if (typeof args[0] === 'object' && args[0] !== null) {
          const opts = args[0] as ScrollToOptions
          const topDelta = typeof opts.top === 'number' ? opts.top : 0
          const leftDelta = typeof opts.left === 'number' ? opts.left : 0
          if (typeof container.scrollBy === 'function') {
            container.scrollBy(opts)
          } else {
            container.scrollTop += topDelta
            container.scrollLeft += leftDelta
          }
        } else {
          const leftDelta = typeof args[0] === 'number' ? args[0] : 0
          const topDelta = typeof args[1] === 'number' ? args[1] : 0
          if (typeof container.scrollBy === 'function') {
            container.scrollBy(leftDelta, topDelta)
          } else {
            container.scrollLeft += leftDelta
            container.scrollTop += topDelta
          }
        }
        try {
          Object.defineProperty(window, 'scrollY', {
            value: container.scrollTop,
            configurable: true
          })
          Object.defineProperty(window, 'scrollX', {
            value: container.scrollLeft,
            configurable: true
          })
          window.dispatchEvent(new Event('scroll'))
        } catch {
          // safe ignore
        }
      } else {
        originalScrollBy.apply(window, args as [number, number])
      }
    }) as typeof window.scrollBy

    return () => {
      window.scrollTo = originalScrollTo
      window.scrollBy = originalScrollBy
      try {
        delete (window as unknown as { scrollY?: number }).scrollY
        delete (window as unknown as { scrollX?: number }).scrollX
      } catch {
        // safe ignore
      }
    }
  }, [])

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    try {
      Object.defineProperty(window, 'scrollY', {
        value: event.currentTarget.scrollTop,
        configurable: true
      })
      window.dispatchEvent(new Event('scroll'))
    } catch {
      // safe ignore
    }
  }

  // None of the full-screen wrappers below paints a background, so the body
  // backdrop (app/globals.css) shows through; the signed-in ones carry
  // `main[data-app-shell]` so the glows sit below the top bar, as on the
  // server layout.
  if (shellState.status === 'loading') {
    return (
      <div
        ref={scrollContainerRef}
        role="status"
        aria-label="Loading offline timeline"
        className="fixed inset-0 z-20 min-h-dvh overflow-y-auto safe-area-px"
        onScroll={handleScroll}
      >
        <NavPreferencesProvider>
          <MobileNavigationProvider>
            <PendingProfileNavigationProvider>
              <div className="min-h-dvh">
                <Sidebar isLoading domainName={domainName} />
                <MobileNav domainName={domainName} />
                <main
                  id={MAIN_CONTENT_ID}
                  data-app-shell=""
                  className={cn(
                    'flex min-h-dvh flex-col overflow-x-clip pb-6 outline-none',
                    'md:pl-[72px] md:[--sidebar-w:72px] xl:pl-[280px] xl:[--sidebar-w:280px]'
                  )}
                >
                  <div className="mx-auto flex w-full max-w-content flex-1 flex-col px-4 pb-6">
                    <TimelineLoading />
                  </div>
                </main>
              </div>
            </PendingProfileNavigationProvider>
          </MobileNavigationProvider>
        </NavPreferencesProvider>
      </div>
    )
  }

  if (shellState.status === 'empty-cache-offline') {
    return (
      <main
        id={MAIN_CONTENT_ID}
        className="fixed inset-0 z-20 min-h-dvh overflow-y-auto flex flex-col justify-center items-center p-6 outline-none"
      >
        <div className="w-full max-w-md">
          <EmptyState icon={WifiOff} title="You are offline">
            No cached timeline found for this device. Please connect to the
            internet to load your timeline.
          </EmptyState>
        </div>
      </main>
    )
  }

  if (shellState.status === 'empty-cache-unauthorized') {
    return (
      <main
        id={MAIN_CONTENT_ID}
        className="fixed inset-0 z-20 min-h-dvh overflow-y-auto flex flex-col justify-center items-center p-6 outline-none"
      >
        <div className="w-full max-w-md">
          <EmptyState
            icon={UserX}
            title="Not signed in"
            action={
              <Button asChild size="sm">
                {/* Only drawn on the client, after init: no hydration mismatch. */}
                <Link href={signInPath()}>Sign in</Link>
              </Button>
            }
          >
            Please sign in to view your timeline.
          </EmptyState>
        </div>
      </main>
    )
  }

  const { bootstrap } = shellState
  // The worker serves this shell for `/`, so it stands in for the paused page
  // the server layout draws. The offline Drafts list is this device's own.
  if (view === 'timeline' && bootstrap.planLapsed && isPaused(bootstrap)) {
    return (
      <div
        ref={scrollContainerRef}
        className="fixed inset-0 z-20 min-h-dvh overflow-y-auto safe-area-px"
        onScroll={handleScroll}
      >
        {/* Signing out asks about the posts this device has not sent. */}
        <DraftsProvider
          accountId={bootstrap.accountId}
          actorId={bootstrap.actorId}
        >
          <PausedAccount logoSrc={logoSrc} {...bootstrap.planLapsed}>
            {null}
          </PausedAccount>
        </DraftsProvider>
      </div>
    )
  }
  // As on the server Home, the filter exists only with a linked Bluesky
  // account; read from the live bootstrap, so its refresh can turn it off.
  const network = bootstrap.hasBlueskyAccount ? requestedNetwork : undefined
  const timeline = network ? shellState.filteredTimeline : shellState.timeline

  const user = {
    name: bootstrap.user.name || bootstrap.user.username,
    username: bootstrap.user.username,
    handle: bootstrap.user.handle,
    avatarUrl: isRealAvatar(bootstrap.user.avatarUrl)
      ? (bootstrap.user.avatarUrl ?? undefined)
      : undefined
  }

  const currentActor = {
    id: bootstrap.currentActor.id,
    username: bootstrap.currentActor.username,
    domain: bootstrap.currentActor.domain,
    name: bootstrap.currentActor.name,
    iconUrl: isRealAvatar(bootstrap.currentActor.iconUrl)
      ? bootstrap.currentActor.iconUrl
      : null
  }

  const formattedActors = (bootstrap.actors || []).map((a) => ({
    id: a.id,
    username: a.username,
    domain: a.domain,
    name: a.name,
    iconUrl: isRealAvatar(a.iconUrl) ? a.iconUrl : null,
    deletionStatus: a.deletionStatus ?? null,
    deletionScheduledAt: a.deletionScheduledAt ?? null
  }))

  const formattedLists = (bootstrap.lists || []).map((l) => ({
    id: l.id,
    title: l.title
  }))

  return (
    <div
      ref={scrollContainerRef}
      className="fixed inset-0 z-20 min-h-dvh overflow-y-auto safe-area-px"
      onScroll={handleScroll}
    >
      <InstanceLimitsProvider {...bootstrap.instanceLimits}>
        <PlaybackPreferencesProvider
          actorId={bootstrap.actorId}
          initialAutoplayGifs={bootstrap.readingAutoplayGifs ?? false}
          initialShowCounts={bootstrap.readingShowCounts ?? true}
        >
          <PostModerationProvider
            actorId={bootstrap.actorId}
            blueskyActorId={bootstrap.blueskyActorId ?? null}
            initialMediaDisplay={bootstrap.readingExpandMedia ?? 'default'}
          >
            <NavPreferencesProvider
              initialOrder={bootstrap.navOrder}
              initialHidden={bootstrap.navHidden}
            >
              <MobileNavigationProvider>
                <PendingProfileNavigationProvider>
                  <DraftsProvider
                    accountId={bootstrap.accountId}
                    actorId={bootstrap.actorId}
                    heldPostIds={bootstrap.heldPostIds}
                  >
                    {/* The home-screen New post shortcut lands here
                        (`/app?new-post`), so the shell offers New post as
                        the signed-in layout does. */}
                    <NewPostProvider
                      host={bootstrap.host}
                      profile={bootstrap.profile}
                      isMediaUploadEnabled={bootstrap.isMediaUploadEnabled}
                    >
                      <div className="min-h-dvh">
                        <UnreadCountProvider
                          actorId={bootstrap.actorId}
                          count={bootstrap.unreadCount}
                          renderedAt={bootstrap.currentTime}
                        >
                          <Sidebar
                            user={user}
                            currentActor={currentActor}
                            actors={formattedActors}
                            unreadCount={bootstrap.unreadCount}
                            openReportCount={bootstrap.openReportCount ?? 0}
                            fitnessUrl={bootstrap.fitnessUrl}
                            galleryUrl={bootstrap.galleryUrl}
                            isAdmin={bootstrap.isAdmin}
                            lists={formattedLists}
                            features={bootstrap.features}
                            domainName={domainName}
                          />
                          <MobileNav
                            user={user}
                            currentActor={currentActor}
                            actors={formattedActors}
                            unreadCount={bootstrap.unreadCount}
                            openReportCount={bootstrap.openReportCount ?? 0}
                            fitnessUrl={bootstrap.fitnessUrl}
                            galleryUrl={bootstrap.galleryUrl}
                            isAdmin={bootstrap.isAdmin}
                            lists={formattedLists}
                            features={bootstrap.features}
                            domainName={domainName}
                          />
                        </UnreadCountProvider>
                        <main
                          id={MAIN_CONTENT_ID}
                          data-app-shell=""
                          className={cn(
                            'flex min-h-dvh flex-col overflow-x-clip pb-[calc(1.5rem+var(--new-post-fab-clearance,0px))] outline-none',
                            'md:pl-[72px] md:[--sidebar-w:72px] xl:pl-[280px] xl:[--sidebar-w:280px]'
                          )}
                        >
                          <div
                            data-page-slot=""
                            className="mx-auto flex w-full max-w-content flex-1 flex-col px-4 pb-6"
                          >
                            <ConnectionStatusBar />
                            {view === 'timeline' && (
                              <div className="space-y-6">
                                <MainPageTimeline
                                  // A new filter is a new feed, as on the server Home.
                                  key={`${bootstrap.actorId}:${network ?? 'all'}`}
                                  network={network}
                                  emptyState={
                                    network && connection.state !== 'online' ? (
                                      <EmptyState
                                        icon={CloudOff}
                                        titleAs="h2"
                                        title={`${NETWORK_LABELS[network]} posts not kept offline`}
                                        action={
                                          <Button
                                            asChild
                                            variant="outline"
                                            size="sm"
                                          >
                                            <Link href="/">
                                              Show all networks
                                            </Link>
                                          </Button>
                                        }
                                      >
                                        Your {NETWORK_LABELS[network]} feed
                                        isn&apos;t kept on this device yet.
                                        Connect to the internet to load it.
                                      </EmptyState>
                                    ) : undefined
                                  }
                                  host={bootstrap.host}
                                  currentTime={
                                    bootstrap.currentTime || bootstrap.savedAt
                                  }
                                  statuses={timeline?.statuses || []}
                                  timelineContext={{
                                    ancestorsById: timeline?.ancestorsById || {}
                                  }}
                                  initialNextMaxStatusId={
                                    timeline?.nextMaxStatusId ?? null
                                  }
                                  profile={bootstrap.profile}
                                  isMediaUploadEnabled={
                                    bootstrap.isMediaUploadEnabled
                                  }
                                  initialFiles={shareSeed?.media}
                                  initialFitnessFile={shareSeed?.fitnessFile}
                                  initialText={shareSeed?.text}
                                  composerNotice={
                                    <>
                                      {bootstrap.planLapsed ? (
                                        <PlanLapsedNotice
                                          access={bootstrap.planLapsed.access}
                                          lapsedAt={
                                            bootstrap.planLapsed.lapsedAt
                                          }
                                        />
                                      ) : null}
                                      {sessionConfirmed ? (
                                        <ShareTargetIntake
                                          isMediaUploadEnabled={
                                            bootstrap.isMediaUploadEnabled
                                          }
                                          onSeed={setShareSeed}
                                        />
                                      ) : null}
                                    </>
                                  }
                                  initialSegments={timeline?.segments}
                                  initialScrollAnchor={timeline?.scrollAnchor}
                                  initialLastRefreshedAt={
                                    timeline?.lastRefreshedAt
                                  }
                                  refreshOnMount={true}
                                  readingGroupBoosts={
                                    bootstrap.readingGroupBoosts
                                  }
                                  postLineLimit={bootstrap.postLineLimit}
                                  // The worker serves this shell for `/`, so it must
                                  // draw what the server Home draws.
                                  hasNetworkMenu={bootstrap.hasBlueskyAccount}
                                  onUnauthorized={handleUnauthorized}
                                />
                              </div>
                            )}
                            {view === 'drafts' && (
                              <DraftsPage
                                host={bootstrap.host}
                                profile={bootstrap.profile}
                                currentTime={openedAt}
                                isMediaUploadEnabled={
                                  bootstrap.isMediaUploadEnabled
                                }
                              />
                            )}
                            {view === 'unavailable' && (
                              <div className="space-y-6">
                                <PageHeader title="Offline" />
                                <EmptyState
                                  icon={CloudOff}
                                  titleAs="h2"
                                  title="Not kept for offline"
                                  action={
                                    <Button asChild size="sm">
                                      <Link href="/drafts">Open drafts</Link>
                                    </Button>
                                  }
                                >
                                  This page wasn&apos;t kept on this device.
                                  Connect to the internet to open it.
                                </EmptyState>
                              </div>
                            )}
                          </div>
                          <PendingProfileOverlay variant="signed-in" />
                        </main>
                        <SessionKeepAlive />
                        <ConnectionAnnouncer />
                      </div>
                    </NewPostProvider>
                  </DraftsProvider>
                </PendingProfileNavigationProvider>
              </MobileNavigationProvider>
            </NavPreferencesProvider>
          </PostModerationProvider>
        </PlaybackPreferencesProvider>
      </InstanceLimitsProvider>
    </div>
  )
}
