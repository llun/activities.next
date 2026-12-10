'use client'

import { usePathname, useRouter } from 'next/navigation'
import {
  FC,
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'

import { ProfileLoading } from '@/app/(timeline)/[actor]/(profile)/loading'
import { OpenStatusPathContext } from '@/lib/components/posts/useOpenStatusPath'
import { cn } from '@/lib/utils'

import {
  getProfileNavigationTarget,
  getStatusNavigationTarget,
  isSameTabNavigationClick
} from './profileNavigationTarget'

// If the router never commits (a navigation that was cancelled or failed
// without changing the URL), stop covering the page that is still there.
export const PENDING_NAVIGATION_TIMEOUT_MS = 15_000

// A post opens in about 250 ms in production. The row that was pressed dims at
// once; the thin progress bar waits this long, so a fast open does not flash
// it, while anything slower (a cold activity page, a remote post fetched
// before the page can render) shows it.
export const PENDING_STATUS_DELAY_MS = 150

// The pressed row is found from the last click, which `openStatusPath` may
// follow only after an await (a post without a public id hashes its url).
const PRESSED_ROW_WINDOW_MS = 1_000

// Marks the row a post was opened from until the navigation ends; styled in
// app/globals.css. A row is an element carrying `OPEN_ROW_ATTRIBUTE`: a feed
// row, a thread reply, a part of a self-thread run, an ancestor.
export const OPENING_ROW_ATTRIBUTE = 'data-opening'
export const OPEN_ROW_ATTRIBUTE = 'data-open-row'

interface PendingNavigation {
  href: string
  fromPathname: string | null
}

// `null` while nothing is pending or the delay has not elapsed.
const VisibleStatusNavigationContext = createContext<PendingNavigation | null>(
  null
)

const PendingProfileNavigationContext = createContext<PendingNavigation | null>(
  null
)

/**
 * Shows the profile skeleton the moment a profile link is clicked.
 *
 * Profile links do not prefetch (see "Link prefetching in feeds" in
 * docs/architecture.md), so the router has nothing to render until the server
 * answers, and the old page sat unchanged for that whole round trip. This
 * watches clicks on same-tab links to `/@user@domain` and reports the pending
 * profile until the pathname changes, when the route's own `loading.tsx` (the
 * same skeleton) or the page takes over.
 */
export const PendingProfileNavigationProvider: FC<{ children: ReactNode }> = ({
  children
}) => {
  const pathname = usePathname()
  const router = useRouter()
  const [pending, setPending] = useState<PendingNavigation | null>(null)
  const [pendingStatus, setPendingStatus] = useState<PendingNavigation | null>(
    null
  )
  // The pending status navigation whose delay has elapsed (compared by
  // identity, so a newer navigation starts hidden again).
  const [shownStatus, setShownStatus] = useState<PendingNavigation | null>(null)

  // The navigation committed (or the visitor went elsewhere): drop the
  // pending state during render so the destination never paints under it.
  if (pending && pending.fromPathname !== pathname) {
    setPending(null)
  }
  if (pendingStatus && pendingStatus.fromPathname !== pathname) {
    setPendingStatus(null)
  }

  // Read through a ref so `openStatusPath` stays stable across navigations
  // (memoized rows depend on it).
  const pathnameRef = useRef(pathname)
  useEffect(() => {
    pathnameRef.current = pathname
  }, [pathname])

  // The last click, so a post open can dim the row it came from.
  const lastClickRef = useRef<{ target: Element; at: number } | null>(null)
  const pressedRowRef = useRef<Element | null>(null)

  const releasePressedRow = useCallback(() => {
    pressedRowRef.current?.removeAttribute(OPENING_ROW_ATTRIBUTE)
    pressedRowRef.current?.removeAttribute('aria-busy')
    pressedRowRef.current = null
  }, [])

  const pressRowOfLastClick = useCallback(() => {
    // No fresh click (an open from code, or a link click the capture listener
    // already handled): leave the pressed row as it is.
    const click = lastClickRef.current
    lastClickRef.current = null
    if (!click || Date.now() - click.at > PRESSED_ROW_WINDOW_MS) return
    releasePressedRow()
    const row = click.target.closest(`[${OPEN_ROW_ATTRIBUTE}]`)
    if (!row) return
    row.setAttribute(OPENING_ROW_ATTRIBUTE, '')
    row.setAttribute('aria-busy', 'true')
    pressedRowRef.current = row
  }, [releasePressedRow])

  const openStatusPath = useCallback(
    (path: string) => {
      const current = pathnameRef.current
      if (path.split(/[?#]/)[0] !== current) {
        setPendingStatus({ href: path, fromPathname: current })
        pressRowOfLastClick()
      }
      router.push(path)
    },
    [router, pressRowOfLastClick]
  )

  useEffect(() => {
    // Capture phase: some profile links stop propagation of their click.
    const onClick = (event: MouseEvent) => {
      lastClickRef.current =
        event.target instanceof Element
          ? { target: event.target, at: Date.now() }
          : null
      const href = getProfileNavigationTarget(event, window.location)
      const statusHref = href
        ? null
        : getStatusNavigationTarget(event, window.location)
      if (href) {
        setPending({ href, fromPathname: pathname })
        setPendingStatus(null)
      } else if (statusHref) {
        // A plain link to a post (the Fitness calendar, records, a
        // notification): the same feedback as an open done in code.
        setPending(null)
        setPendingStatus({ href: statusHref, fromPathname: pathname })
        pressRowOfLastClick()
      } else if (isSameTabNavigationClick(event)) {
        // Another same-tab link replaces whatever was pending. If it keeps
        // the pathname, the render-phase clear would never fire and the
        // skeleton would cover the page until the safety timeout.
        setPending(null)
        setPendingStatus(null)
      }
    }
    // A plain `<a>` reloads the document; coming back to it from the
    // back/forward cache must not restore the skeleton. A fresh load's own
    // `pageshow` (after `load`) leaves an open already in flight alone.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      setPending(null)
      setPendingStatus(null)
    }
    // Back/forward replaces the pending navigation too.
    const onPopState = () => {
      setPending(null)
      setPendingStatus(null)
    }
    window.addEventListener('click', onClick, true)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('popstate', onPopState)
    }
  }, [pathname])

  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(
      () => setPending(null),
      PENDING_NAVIGATION_TIMEOUT_MS
    )
    return () => clearTimeout(timer)
  }, [pending])

  // The row stays dimmed exactly as long as its open is pending.
  useEffect(() => {
    if (!pendingStatus) releasePressedRow()
  }, [pendingStatus, releasePressedRow])
  useEffect(() => releasePressedRow, [releasePressedRow])

  useEffect(() => {
    if (!pendingStatus) return
    const showTimer = setTimeout(
      () => setShownStatus(pendingStatus),
      PENDING_STATUS_DELAY_MS
    )
    const clearTimer = setTimeout(
      () => setPendingStatus(null),
      PENDING_NAVIGATION_TIMEOUT_MS
    )
    return () => {
      clearTimeout(showTimer)
      clearTimeout(clearTimer)
    }
  }, [pendingStatus])

  return (
    <PendingProfileNavigationContext.Provider value={pending}>
      <VisibleStatusNavigationContext.Provider
        value={shownStatus === pendingStatus ? shownStatus : null}
      >
        <OpenStatusPathContext.Provider value={openStatusPath}>
          {children}
        </OpenStatusPathContext.Provider>
      </VisibleStatusNavigationContext.Provider>
    </PendingProfileNavigationContext.Provider>
  )
}

export const usePendingProfileNavigation = () =>
  useContext(PendingProfileNavigationContext)

const OVERLAY_CLASS = {
  // Covers the `(timeline)` layout's content column, beside the sidebar
  // (72px rail from `md`, 280px from `xl`) and under it, the mobile drawer and
  // modals, but over the pages' sticky headers. Both variants pad by the
  // left and right safe areas like the body, and the rail grows by the left
  // one, so the skeleton lines up with the page it stands in for.
  'signed-in':
    'inset-y-0 right-0 left-0 z-35 pr-[env(safe-area-inset-right,0px)] pl-[env(safe-area-inset-left,0px)] md:left-[calc(72px+env(safe-area-inset-left,0px))] md:pl-0 xl:left-[calc(280px+env(safe-area-inset-left,0px))]',
  // Below `PublicShell`'s sticky top bar (h-16 plus its bottom border).
  public: 'inset-x-0 bottom-0 top-[calc(4rem+1px)] z-20 safe-area-px'
} as const

const COLUMN_CLASS = {
  // Mirrors the `(timeline)` layout's content wrapper.
  'signed-in': 'mx-auto flex w-full max-w-content flex-col px-4 pb-6',
  // Mirrors `PublicShell`'s reading column.
  public:
    'mx-auto flex w-full max-w-[680px] flex-col px-4 py-6 max-md:max-w-none'
} as const

const PROGRESS_BAR_CLASS = {
  // Along the top edge of the same content column, under the status bar's
  // safe area.
  'signed-in':
    'top-[env(safe-area-inset-top,0px)] right-0 left-0 z-35 md:left-[calc(72px+env(safe-area-inset-left,0px))] xl:left-[calc(280px+env(safe-area-inset-left,0px))]',
  // Just under `PublicShell`'s sticky top bar (h-16 plus its bottom border),
  // like the profile overlay.
  public: 'inset-x-0 top-[calc(4rem+1px)] z-20'
} as const

interface PendingProfileOverlayProps {
  variant: keyof typeof OVERLAY_CLASS
}

/**
 * What stands in for the next page while a navigation is pending. A profile
 * gets its skeleton laid over the current page at once: an overlay rather than
 * a swap, so the page underneath keeps the height and scroll position the
 * browser records for Back when the navigation commits. A post gets no
 * skeleton: the page stays readable, the pressed row dims
 * (`OPENING_ROW_ATTRIBUTE`) and, after `PENDING_STATUS_DELAY_MS`, a thin
 * progress bar runs along the top of the column until the post arrives whole.
 */
export const PendingProfileOverlay: FC<PendingProfileOverlayProps> = ({
  variant
}) => {
  const pending = usePendingProfileNavigation()
  const pendingStatus = useContext(VisibleStatusNavigationContext)

  // The live region stays mounted and only its text changes: a region
  // inserted with its text already in it is often not read out.
  const announcement = (
    <span role="status" className="sr-only">
      {!pending && pendingStatus ? 'Opening post' : ''}
    </span>
  )

  if (pending) {
    return (
      <>
        <div
          data-testid="pending-profile-overlay"
          className={cn(
            'app-backdrop fixed overflow-hidden',
            OVERLAY_CLASS[variant]
          )}
        >
          <div className={COLUMN_CLASS[variant]}>
            <ProfileLoading />
          </div>
        </div>
        {announcement}
      </>
    )
  }

  return (
    <>
      {pendingStatus ? (
        <div
          data-testid="pending-status-progress"
          role="progressbar"
          aria-label="Opening post"
          className={cn(
            'pending-progress pointer-events-none fixed h-0.5',
            PROGRESS_BAR_CLASS[variant]
          )}
        />
      ) : null}
      {announcement}
    </>
  )
}
