'use client'

import { X } from 'lucide-react'
import {
  FC,
  HTMLAttributes,
  ReactNode,
  useEffect,
  useRef,
  useState
} from 'react'

import { cn } from '@/lib/utils'

/**
 * The action inside a toast ("View reply", "Undo", "Post them"): an orange
 * text button with a touch-sized hit area on a coarse pointer.
 */
export const TOAST_ACTION_CLASS =
  'min-h-6 shrink-0 rounded-sm px-1 font-semibold text-primary-text outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50 aria-disabled:opacity-50 pointer-coarse:min-h-10'

interface ToastProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'role' | 'children'
> {
  children: ReactNode
  onDismiss: () => void
  /**
   * How long the toast stays, paused while the pointer or focus is on it. 0
   * (the default) keeps it until it is dismissed.
   */
  durationMs?: number
  /** A new value starts the wait again (a second save while it is showing). */
  resetKey?: unknown
  /** A leading glyph, e.g. a tick. */
  icon?: ReactNode
  /**
   * The toast's own live region. Leave it out when the host keeps a polite
   * region mounted and speaks the message there: a region that mounts with its
   * text is often not announced.
   */
  role?: 'status' | 'alert'
  /** The close button's name. */
  dismissLabel?: string
  /**
   * In the flow of the control that raised it (inside a dialog's focus scope)
   * instead of floating at the bottom of the viewport.
   */
  inline?: boolean
  /** Over a surface that is dark in either theme (the photo viewer). */
  tone?: 'default' | 'dark'
}

/**
 * The one toast shell. A floating toast sits centred at the bottom of the
 * viewport, above the safe area, the phone's New post button
 * (`--new-post-fab-clearance`) and a sticky save bar (`--toast-clearance`, see
 * app/globals.css), on the popover surface with the overlay border and a
 * shadow. It waits while the pointer or focus is on it, so an action is never
 * taken away mid-reach, and its close button is 40px under a coarse pointer.
 */
export const Toast: FC<ToastProps> = ({
  children,
  onDismiss,
  durationMs = 0,
  resetKey,
  icon,
  role,
  dismissLabel = 'Dismiss',
  inline = false,
  tone = 'default',
  className,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  onPointerEnter,
  onPointerDown,
  ...rest
}) => {
  // Pointer and focus pause it separately: the pointer leaving must not
  // restart the wait while focus is still on its action.
  const [hovered, setHovered] = useState(false)
  const [focusWithin, setFocusWithin] = useState(false)
  const paused = hovered || focusWithin
  // The latest onDismiss, so a host that passes a new function each render
  // does not restart the wait.
  const dismissRef = useRef(onDismiss)
  useEffect(() => {
    dismissRef.current = onDismiss
  }, [onDismiss])

  const cardRef = useRef<HTMLDivElement>(null)
  // A touch leaves :hover stuck on the toast after the tap, so only a mouse
  // or a hovering pen counts as being on it when a new message arrives.
  const pointerTypeRef = useRef('mouse')
  useEffect(() => {
    // A new message can remove the control the pointer or focus was on, and
    // the browser fires no leave or blur for a removed node, so read where
    // they are now: still on a control that stayed ("Try again") keeps it
    // paused.
    const card = cardRef.current
    setHovered(
      pointerTypeRef.current !== 'touch' && Boolean(card?.matches(':hover'))
    )
    setFocusWithin(Boolean(card?.contains(document.activeElement)))
  }, [resetKey])

  useEffect(() => {
    if (paused || durationMs <= 0) return
    const timer = setTimeout(() => dismissRef.current(), durationMs)
    return () => clearTimeout(timer)
  }, [resetKey, paused, durationMs])

  const card = (
    <div
      ref={cardRef}
      data-slot="toast"
      role={role}
      aria-live={role === 'status' ? 'polite' : undefined}
      className={cn(
        'pointer-events-auto flex max-w-full items-center gap-3 rounded-lg border border-overlay-border bg-popover px-3.5 py-2.5 text-sm text-popover-foreground shadow-lg sm:max-w-lg',
        // Plays once, when the card mounts: a new message keeps the element.
        !inline &&
          'animate-in fade-in-0 slide-in-from-bottom-2 animation-duration-(--motion-base) ease-(--ease-enter)',
        tone === 'dark' && 'dark',
        className
      )}
      onPointerEnter={(event) => {
        pointerTypeRef.current = event.pointerType
        onPointerEnter?.(event)
      }}
      onPointerDown={(event) => {
        pointerTypeRef.current = event.pointerType
        onPointerDown?.(event)
      }}
      onMouseEnter={(event) => {
        setHovered(true)
        onMouseEnter?.(event)
      }}
      onMouseLeave={(event) => {
        setHovered(false)
        onMouseLeave?.(event)
      }}
      onFocus={(event) => {
        setFocusWithin(true)
        onFocus?.(event)
      }}
      onBlur={(event) => {
        // Moving between its own controls keeps it paused.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusWithin(false)
        }
        onBlur?.(event)
      }}
      {...rest}
    >
      {icon}
      {children}
      <button
        type="button"
        aria-label={dismissLabel}
        onClick={onDismiss}
        className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:size-10"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  )

  if (inline) return card

  return (
    <div
      data-slot="toast-viewport"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(1rem+var(--toast-clearance,var(--new-post-fab-clearance,env(safe-area-inset-bottom,0px))))] z-50 flex justify-center pr-[max(1rem,env(safe-area-inset-right,0px))] pl-[max(1rem,env(safe-area-inset-left,0px))]"
    >
      {card}
    </div>
  )
}
