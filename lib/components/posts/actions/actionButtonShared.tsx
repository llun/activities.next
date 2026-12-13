import { FC, ReactNode, useEffect, useState } from 'react'

import { FOCUS_RING_CLASS } from '@/lib/components/ui/focusRing'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '@/lib/components/ui/tooltip'
import { useConnectionStatus } from '@/lib/hooks/useConnectionStatus'
import { cn } from '@/lib/utils'

// Base styling shared by every post action button (like/bookmark/repost).
// Callers append a colour variant via cn(ACTION_BUTTON_CLASS, ...). On a touch
// screen each button is at least 44px square, the touch target floor.
export const ACTION_BUTTON_CLASS = cn(
  'flex cursor-pointer items-center justify-center gap-1.5 rounded-sm px-2 py-1 font-mono text-sm tabular-nums transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11',
  FOCUS_RING_CLASS
)

// For a row built around 24px (a combined thread's part header): the button
// draws 24px tall, and on a touch screen keeps its 44px target by reaching
// 10px past the row above and below instead of growing it, so the row and the
// thread rail's dot beside it stay where they are. `relative z-[1]` lifts the
// button (not its row, which would trap the row's edit history panel under
// the next part) over the positioned post body its overhang reaches into.
export const COMPACT_OVERHANG_CLASS = 'relative z-[1] pointer-coarse:-my-2.5'

export const COMPACT_ACTION_BUTTON_CLASS = `min-h-6 py-0.5 ${COMPACT_OVERHANG_CLASS}`

export const OFFLINE_MESSAGE = "You're offline"

/** True only when the browser is offline; "can't reach" keeps each action's own error path. */
export const useIsOffline = () => useConnectionStatus().state === 'offline'

/**
 * Wraps an action control in the "You're offline" tooltip. Always mounted so
 * going offline never remounts the control (and drops its focus), and always
 * controlled so Radix never switches modes; the tooltip only shows while
 * offline. Radix opens it on focus as well as hover.
 */
export const OfflineTooltip: FC<{ offline: boolean; children: ReactNode }> = ({
  offline,
  children
}) => {
  const [open, setOpen] = useState(false)
  // Back online, a close that follows is never reported (see below), so an
  // open from the last offline spell is dropped here.
  const [wasOffline, setWasOffline] = useState(offline)
  if (wasOffline !== offline) {
    setWasOffline(offline)
    if (!offline) setOpen(false)
  }
  return (
    // Radix reports a close only when it differs from `open`, so an open asked
    // for while online must not be kept: it would show on going offline.
    <Tooltip
      open={offline && open}
      onOpenChange={(next) => setOpen(offline && next)}
    >
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{OFFLINE_MESSAGE}</TooltipContent>
    </Tooltip>
  )
}

const ERROR_DISMISS_MS = 4000

/**
 * Error state that auto-clears after a few seconds — used by action buttons to
 * surface a transient failure tooltip. The returned setter can also be called
 * with `null` to clear immediately (e.g. when the underlying status changes).
 */
export const useDismissingError = () => {
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!error) return

    const timeoutId = setTimeout(() => setError(null), ERROR_DISMISS_MS)
    return () => clearTimeout(timeoutId)
  }, [error])

  return [error, setError] as const
}

const ACTION_ERROR_CLASS =
  'pointer-events-none w-max max-w-[min(12rem,calc(100vw-2rem))] break-words rounded-md border border-overlay-border bg-background px-2 py-1 text-left text-xs'

interface ActionErrorProps {
  message: string
  testId: string
  align?: 'start' | 'center' | 'end'
  /**
   * `note` is a neutral reason (an action the post does not allow), not a
   * failure: muted text, announced politely.
   */
  tone?: 'error' | 'note'
}

/**
 * The transient error tooltip rendered beneath an action button. Trailing
 * buttons centre their message because left-0 can pass the row's right edge
 * once counts push them along, and right-0 can pass its left edge. `end` pins
 * the message to the button's right edge for a button at the row's end.
 */
export const ActionButtonError: FC<ActionErrorProps> = ({
  message,
  testId,
  align = 'start',
  tone = 'error'
}) => (
  <span
    className={cn(
      'absolute top-full z-10 mt-1',
      align === 'center'
        ? 'left-1/2 -translate-x-1/2'
        : align === 'end'
          ? 'right-0'
          : 'left-0',
      ACTION_ERROR_CLASS,
      tone === 'note' ? 'text-muted-foreground' : 'text-destructive-text'
    )}
    data-testid={testId}
    data-row-overlay
    role={tone === 'note' ? 'status' : 'alert'}
  >
    {message}
  </span>
)

/**
 * The same tooltip for actions whose button is not in the row — on a compact
 * post the bookmark and the reaction both live in the ⋯ menu, so their failures
 * have nowhere of their own to hang off and the row shows them instead.
 *
 * They stack rather than sharing one anchor: two of these can be live at once
 * (the writes are independent), and both anchored `right-0 top-full` would
 * render one opaque box exactly on top of the other. Anchored left, clear of
 * the ⋯ menu's own error, which is pinned to the row's right edge.
 */
export const ActionRowErrors: FC<{ errors: ActionErrorProps[] }> = ({
  errors
}) =>
  errors.length === 0 ? null : (
    <div
      className="pointer-events-none absolute left-0 top-full z-10 mt-1 flex flex-col items-start gap-1"
      data-row-overlay
    >
      {errors.map((error) => (
        <span
          key={error.testId}
          className={ACTION_ERROR_CLASS}
          data-testid={error.testId}
          role="alert"
        >
          {error.message}
        </span>
      ))}
    </div>
  )
