'use client'

import {
  AlertTriangle,
  ListChecks,
  LoaderCircle,
  type LucideIcon,
  RefreshCw,
  WifiOff
} from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useLayoutEffect, useState } from 'react'

import { probeNow } from '@/lib/client/connection'
import {
  registerHeaderStripHost,
  useHasHeaderStripHost,
  useSavedFeedUpdatedAt
} from '@/lib/components/connection/headerSlot'
import {
  type SlotMessage,
  formatLastUpdated,
  getSlotMessage
} from '@/lib/components/connection/slotMessage'
import { useSendQueueStatus } from '@/lib/components/drafts/DraftsProvider'
import { breakoutStyle } from '@/lib/components/layout/chromeLayout'
import { Button } from '@/lib/components/ui/button'
import { useConnectionStatus } from '@/lib/hooks/useConnectionStatus'
import { cn } from '@/lib/utils'

// The host the browser is trying to reach. It only matters once the state is
// not online, so the server render (always online) never needs it.
const getConnectionHost = () =>
  typeof window === 'undefined' ? '' : window.location.host

/**
 * The one live region for the whole page, mounted once in the layout. It
 * carries the title only: the bar and the strip are purely visual (they render
 * nothing while online), and a ticking countdown is never announced.
 */
export function ConnectionAnnouncer() {
  const snapshot = useConnectionStatus()
  const queue = useSendQueueStatus()
  const message = getSlotMessage(
    snapshot,
    getConnectionHost(),
    undefined,
    queue
  )
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
    >
      {message?.title}
    </div>
  )
}

// The home feed is `/`, and `/app` is the installed app's launch shell, which
// renders the same timeline from the offline cache.
const HOME_PATHS = new Set(['/', '/app'])

// What the bar and the strips show: the shared message, plus, on home (the
// one page that renders from the offline cache), how old the saved posts are:
// "Showing posts kept offline · updated 5m ago" offline, and "Trying again in 12 s ·
// updated 5m ago" when the server is unreachable. The announcer takes the
// title alone. Re-renders every second while a countdown is showing, and every
// 30 seconds while only the saved posts' age is, so both stay current.
const useSlotMessage = (): SlotMessage | null => {
  const snapshot = useConnectionStatus()
  const queue = useSendQueueStatus()
  const isHome = HOME_PATHS.has(usePathname() ?? '')
  const savedAt = useSavedFeedUpdatedAt()
  // `now` is state, not a `Date.now()` read inside `getSlotMessage`: the React
  // Compiler caches that call on its (unchanged) arguments, so the countdown
  // would never move. It ticks only while something time-based is showing.
  const counting =
    snapshot.state === 'unreachable' && snapshot.nextProbeAt !== null
  const aging = snapshot.state !== 'online' && isHome && savedAt !== null
  const tick = counting ? 1_000 : aging ? 30_000 : null
  const [now, setNow] = useState(() => Date.now())
  // Catch `now` up before the first offline or unreachable frame paints, so a
  // tab that sat online for an hour never shows "updated just now" or a huge
  // countdown for a frame.
  useLayoutEffect(() => {
    if (tick !== null) setNow(Date.now())
  }, [tick])
  useEffect(() => {
    if (tick === null) return
    const id = setInterval(() => setNow(Date.now()), tick)
    return () => clearInterval(id)
  }, [tick])

  const message = getSlotMessage(snapshot, getConnectionHost(), now, queue)
  if (!isHome) return message
  if (message?.kind === 'offline') {
    return {
      ...message,
      detail:
        savedAt === null
          ? 'Showing posts kept offline'
          : `Showing posts kept offline · updated ${formatLastUpdated(savedAt, now)}`
    }
  }
  if (message?.kind === 'unreachable' && savedAt !== null) {
    const age = formatLastUpdated(savedAt, now)
    return {
      ...message,
      // No countdown while the tab is hidden: say what is showing instead.
      detail: `${message.detail ?? 'Showing posts kept offline'} · updated ${age}`
    }
  }
  return message
}

// The sending spinner stops for people who ask for less motion.
const SpinningLoader = ((props) => (
  <LoaderCircle
    {...props}
    className={cn(props.className, 'motion-safe:animate-spin')}
  />
)) as LucideIcon

const ICONS = {
  offline: WifiOff,
  unreachable: AlertTriangle,
  sending: SpinningLoader,
  result: ListChecks
} as const

// A failure stops the spinner: nothing is progressing as it was.
const iconOf = (message: SlotMessage) =>
  message.tone === 'error' ? AlertTriangle : ICONS[message.kind]

// Every strip's fill and icon colour: info, or destructive for a failure.
const surfaceOf = (message: SlotMessage) =>
  message.tone === 'error' ? 'bg-destructive-surface' : 'bg-info-surface'
const iconToneOf = (message: SlotMessage) =>
  message.tone === 'error' ? 'text-destructive-text' : 'text-info-text'

// The numbers in the detail ("12" s, "5m" ago, "2" of "5") are monospace and
// the words around them stay in the text face (docs/architecture.md: dates
// and counts are `font-mono`, words in a sentence are not). Only the figure
// and its letter unit are mono: a mono space would open a visible gap. The
// capture keeps the matches in `split`'s result, at the odd indices.
const TIMING = /(\d+[mhd]?)/

const DetailText = ({ text }: { text: string }) =>
  text.split(TIMING).map((part, index) =>
    index % 2 === 1 ? (
      <span key={index} className="font-mono">
        {part}
      </span>
    ) : (
      part
    )
  )

// The countdown and the "Sending 2 of 5" count change while the title stays
// put, so a screen reader never gets them: the announcer says the title once.
const Detail = ({ message }: { message: SlotMessage }) => (
  <span
    aria-hidden={
      message.kind === 'unreachable' || message.kind === 'sending'
        ? true
        : undefined
    }
    className="tabular-nums"
    data-slot-detail=""
  >
    {message.detail ? <DetailText text={message.detail} /> : null}
  </span>
)

function RetryButton({ className }: { className?: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      onClick={() => void probeNow()}
    >
      <RefreshCw aria-hidden="true" />
      Retry
    </Button>
  )
}

function QueueLink({ label }: { label: string }) {
  return (
    <Button asChild variant="ghost" size="sm">
      <Link href="/drafts">{label}</Link>
    </Button>
  )
}

/** Retry for a connection message; Pause and Review or View for the queue's. */
function SlotActions({
  message,
  className
}: {
  message: SlotMessage
  className?: string
}) {
  const queue = useSendQueueStatus()
  if (message.retry) return <RetryButton className={className} />
  if (message.kind === 'sending') {
    return (
      <div className={cn('flex items-center gap-2', className)}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          // A failed pause leaves the queue running and says so in the
          // title; pressing Pause again retries it.
          onClick={() => void queue?.pause()}
        >
          Pause
        </Button>
        <QueueLink label="Review" />
      </div>
    )
  }
  if (message.kind === 'result') {
    return (
      <div className={className}>
        <QueueLink label="View" />
      </div>
    )
  }
  return null
}

// The desktop strip's one row, shared by the header's strip and the fallback:
// the title, then the detail on the same line, then the actions.
const DesktopStripRow = ({ message }: { message: SlotMessage }) => {
  const Icon = iconOf(message)
  return (
    <div className="mx-auto flex min-h-11 max-w-content items-center gap-3 px-4 py-1.5">
      <Icon
        className={cn('size-4 shrink-0', iconToneOf(message))}
        aria-hidden="true"
      />
      <p className="min-w-0 flex-1 text-sm break-words">
        <span className="font-semibold">{message.title}</span>
        {message.detail ? (
          <span className="ml-2 text-muted-foreground">
            <Detail message={message} />
          </span>
        ) : null}
      </p>
      <SlotActions message={message} className="shrink-0" />
    </div>
  )
}

/**
 * Desktop fallback, for a page with no sticky `PageHeader` to carry the strip
 * (a profile, a single post): the same strip, full width and pinned to the top
 * of the content column, so it stays while the page scrolls. Hidden while a
 * header hosts the strip. Not `data-page-chrome`: it comes before the page in
 * its slot, and what follows chrome there dims (app/globals.css). Purely
 * visual: `ConnectionAnnouncer` is the one live region, so this and the strips
 * never announce twice.
 */
export function ConnectionStatusBar() {
  const message = useSlotMessage()
  const hasHeaderStrip = useHasHeaderStripHost()
  if (!message || hasHeaderStrip) return null
  return (
    <div
      ref={trackStripHeight}
      data-connection-fallback-strip=""
      className={cn(
        'sticky top-0 z-20 border-b max-md:hidden',
        surfaceOf(message)
      )}
      style={breakoutStyle}
    >
      <DesktopStripRow message={message} />
    </div>
  )
}

// A strip wraps taller than its minimum (a long host, a large font), so its
// real height goes in `--status-strip-h` while it shows, for whatever is
// pinned under the bar or header; globals.css keeps the minimum as the
// fallback until the first measurement. The phone and desktop strips are both
// mounted and one is `display: none` (zero high), and during a navigation the
// outgoing strip can briefly share the page with the incoming one, so a strip
// clears the variable only while it is still the last strip that wrote it
// (the same height from another strip does not count): the hidden or
// outgoing one never wipes the visible one's.
const STRIP_HEIGHT = '--status-strip-h'
let stripHeightOwner: HTMLDivElement | null = null
const trackStripHeight = (strip: HTMLDivElement | null) => {
  if (!strip || typeof ResizeObserver === 'undefined') return
  const root = document.documentElement
  const release = () => {
    if (stripHeightOwner !== strip) return
    root.style.removeProperty(STRIP_HEIGHT)
    stripHeightOwner = null
  }
  const observer = new ResizeObserver(() => {
    const height = strip.getBoundingClientRect().height
    if (height > 0) {
      stripHeightOwner = strip
      root.style.setProperty(STRIP_HEIGHT, `${height}px`)
    } else {
      // Zero while hidden at this width: leave the variable to the stylesheet
      // or to the strip that is showing.
      release()
    }
  })
  observer.observe(strip)
  return () => {
    observer.disconnect()
    release()
  }
}

/**
 * Phone: the strip sticky under the compact bar (56px plus the top safe area).
 * `data-connection-strip` is what globals.css keys `--status-strip-h` on, so
 * scroll padding and the new-posts pill clear it.
 */
export function ConnectionStatusStrip({ className }: { className?: string }) {
  const message = useSlotMessage()
  if (!message) return null
  const Icon = iconOf(message)
  return (
    <div
      ref={trackStripHeight}
      data-connection-strip=""
      data-page-chrome=""
      className={cn(
        'sticky top-[calc(56px+env(safe-area-inset-top,0px))] z-30 md:hidden',
        'flex min-h-[52px] items-center gap-3 border-b px-4',
        surfaceOf(message),
        // The compact header's spacing: it continues the bar.
        className
      )}
      style={breakoutStyle}
    >
      <Icon
        className={cn('size-4 shrink-0', iconToneOf(message))}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold break-words">{message.title}</p>
        {message.detail ? (
          <p className="text-xs text-muted-foreground break-words">
            <Detail message={message} />
          </p>
        ) : null}
      </div>
      <SlotActions message={message} className="shrink-0" />
    </div>
  )
}

/**
 * From `md` up: the strip along the bottom of the sticky `PageHeader`, the
 * desktop twin of the phone strip, so the message scrolls with the header and
 * never sits on top of it. Mounting registers the header as the slot's host,
 * which hides the layout's fallback strip; it registers while online too, and
 * in a layout effect, so neither an online change nor a navigation paints the
 * two strips together (or neither) for a frame.
 * `data-connection-header-strip` is what globals.css keys the desktop
 * `--status-strip-h` fallback on.
 */
export function ConnectionStatusHeaderStrip() {
  const message = useSlotMessage()
  useLayoutEffect(() => registerHeaderStripHost(), [])
  if (!message) return null
  return (
    <div
      ref={trackStripHeight}
      data-connection-header-strip=""
      className={cn('border-t max-md:hidden', surfaceOf(message))}
    >
      <DesktopStripRow message={message} />
    </div>
  )
}
