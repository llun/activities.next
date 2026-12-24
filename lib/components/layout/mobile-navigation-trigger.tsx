'use client'

import { Menu } from 'lucide-react'
import { forwardRef, useEffect, useState } from 'react'

import { useMobileNavigation } from '@/lib/components/layout/mobile-navigation-context'
import { DialogTrigger } from '@/lib/components/ui/dialog'
import { cn } from '@/lib/utils'

export type MobileNavigationTriggerProps =
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    /**
     * `bar` sits at the start of the compact page bar. `floating` is the
     * profile page's floating keycap button (2 px corner), fixed over the
     * cover at the top-left inset: it has no bar behind it, so it carries its
     * own solid, theme-aware surface, `--input` border and keycap bottom edge
     * to stay legible over a bright or dark cover and over the feed once the
     * cover scrolls away.
     * It shows at the top of the page and while the reader scrolls back up,
     * and hides once they scroll down past the top, so it never sits over the
     * text being read: hidden, it is also not clickable. It stays shown while
     * it has focus or the drawer is open.
     */
    variant?: 'bar' | 'floating'
  }

// Within this many pixels of the top the floating button always shows.
export const FLOATING_TRIGGER_TOP_PX = 64
// How far the page must move in one direction before the button changes, so a
// finger's jitter does not flicker it.
export const FLOATING_TRIGGER_SCROLL_SLOP_PX = 8
// The keys that move or act on focus, which make the last input a keyboard's.
const NAVIGATION_KEYS = new Set([
  'Tab',
  'Enter',
  ' ',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

/**
 * Whether the floating button hides: once the page is scrolled down past
 * `FLOATING_TRIGGER_TOP_PX`, until it is scrolled back up by
 * `FLOATING_TRIGGER_SCROLL_SLOP_PX` or returns to the top. Listens only while
 * `enabled`, passively, and cleans up its listeners.
 */
const useHiddenWhileScrollingDown = (enabled: boolean) => {
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    if (!enabled) return
    // The furthest point reached in the current direction: down while it is
    // hidden, up while it shows. A turn is measured from there.
    let anchorY = window.scrollY
    let isHidden = false
    // Whether the reader's last input was a key. Browsers disagree on whether
    // a focus Radix sets after a tap is `:focus-visible` (WebKit can say yes),
    // so the input itself decides.
    let lastInputWasKey = false
    const onKeyDown = (event: KeyboardEvent) => {
      // A lone modifier (or a key the browser forwards, like a media key) is
      // not someone moving focus with the keyboard.
      if (!NAVIGATION_KEYS.has(event.key)) return
      lastInputWasKey = true
    }
    const onPointerDown = () => {
      lastInputWasKey = false
    }
    // Focus keeps it shown (see the trigger). Radix hands focus back to it
    // when a tap closes the drawer, even while it is hidden, and a scroll does
    // not move focus, so that focus is dropped on every scroll while it is
    // hidden; a keyboard reader's stays, so they keep seeing what they are on.
    const dropTapFocus = () => {
      const active = document.activeElement
      if (
        !lastInputWasKey &&
        active instanceof HTMLElement &&
        active.hasAttribute('data-floating-nav-trigger')
      ) {
        active.blur()
      }
    }
    const update = (next: boolean) => {
      isHidden = next
      setHidden(next)
    }
    const step = (y: number) => {
      // The top first: a page no taller than the viewport has nothing past
      // its end, and must still bring the button back.
      if (y <= FLOATING_TRIGGER_TOP_PX) {
        anchorY = y
        if (isHidden) update(false)
        return
      }
      // iOS bounces past the bottom and settles back; that settle is not the
      // reader scrolling up, so a position past the end is ignored.
      const maxY = document.documentElement.scrollHeight - window.innerHeight
      if (y > maxY) return
      if (isHidden ? y > anchorY : y < anchorY) {
        anchorY = y
      } else if (Math.abs(y - anchorY) > FLOATING_TRIGGER_SCROLL_SLOP_PX) {
        anchorY = y
        update(!isHidden)
      }
    }
    const onScroll = () => {
      step(window.scrollY)
      if (isHidden) dropTapFocus()
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
      // The next listener starts shown, so the state does too.
      setHidden(false)
    }
  }, [enabled])

  return hidden
}

const VARIANT_CLASS = {
  bar: 'relative flex h-11 w-11 items-center justify-center rounded-lg text-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
  floating:
    'fixed top-[calc(env(safe-area-inset-top,0px)+16px)] left-[calc(env(safe-area-inset-left,0px)+16px)] z-30 flex size-11 items-center justify-center rounded-md border border-input bg-popover text-popover-foreground shadow-[inset_0_-2px_0_var(--control-edge)] transition-[opacity,translate] duration-200 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-foreground motion-reduce:transition-none'
} as const

/**
 * Opens the mobile navigation drawer. Both variants are the same Radix
 * `DialogTrigger` under the one `MobileNavigationProvider`, so they open the
 * same drawer and focus returns to whichever one opened it.
 *
 * The button carries no unread count: counts live on the drawer's own rows,
 * so its accessible name is always "Open navigation".
 */
export const MobileNavigationTrigger = forwardRef<
  HTMLButtonElement,
  MobileNavigationTriggerProps
>(function MobileNavigationTrigger(
  { className, variant = 'bar', ...props },
  ref
) {
  const nav = useMobileNavigation()
  const isFloating = variant === 'floating'
  const isScrolledAway = useHiddenWhileScrollingDown(isFloating && nav !== null)
  if (!nav) return null

  // Hidden only with the drawer closed. Focus brings it back in CSS, so a
  // keyboard reader, or a screen reader that focuses it, sees and can press
  // it (`focus`, not `focus-visible`, which a screen reader's focus does not
  // always match).
  const isHidden = isFloating && isScrolledAway && !nav.isOpen

  return (
    <DialogTrigger asChild>
      <button
        ref={ref}
        type="button"
        aria-label="Open navigation"
        data-floating-nav-trigger={isFloating ? '' : undefined}
        data-page-chrome={isFloating ? '' : undefined}
        data-scroll-hidden={isHidden ? '' : undefined}
        className={cn(
          VARIANT_CLASS[variant],
          isHidden &&
            'pointer-events-none -translate-y-2 opacity-0 focus:pointer-events-auto focus:translate-y-0 focus:opacity-100',
          'md:hidden',
          className
        )}
        {...props}
      >
        <Menu className="h-5 w-5" aria-hidden="true" />
      </button>
    </DialogTrigger>
  )
})
