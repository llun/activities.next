'use client'

import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { type ReactNode, useEffect, useRef } from 'react'

import { useMobileNavigation } from '@/lib/components/layout/mobile-navigation-context'
import {
  DialogClose,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { cn } from '@/lib/utils'

export interface MobileNavigationDrawerProps {
  /**
   * The drawer's body. It receives `onNavigate`, which every destination link
   * calls so the drawer closes on selection and does not hand focus back to
   * the (possibly unmounted) menu button. `onStay` closes it for a tap that
   * stays on the open page, so focus returns to the menu button, and runs
   * `afterClose` once the drawer has let go of the page's scroll lock.
   */
  children: (
    onNavigate: () => void,
    onStay: (afterClose?: () => void) => void
  ) => ReactNode
}

/**
 * The left drawer shell of the signed-in mobile navigation (`MobileNav`): the
 * overlay, the `min(320px, 100vw - 48px)` panel sliding in from the left, the
 * 44px close button, and the focus rules. An outside tap, the close button and
 * Escape all close it through Radix; focus returns to whichever trigger opened
 * it unless the visitor navigated away or the viewport grew to `md`, where the
 * trigger is hidden.
 */
export function MobileNavigationDrawer({
  children
}: MobileNavigationDrawerProps) {
  const nav = useMobileNavigation()
  const pathname = usePathname()
  const navigatedRef = useRef(false)
  const afterCloseRef = useRef<(() => void) | null>(null)
  const initialPathnameRef = useRef(pathname)
  const wasOpenRef = useRef(false)

  const isOpen = nav?.isOpen ?? false
  const setOpen = nav?.setOpen

  // Record where the drawer opened only on the opening render. A route change
  // while it is open must not overwrite it: this effect runs before the
  // provider's close-on-route-change effect, so re-recording here would make
  // the close below read the new pathname as "not navigated".
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      navigatedRef.current = false
      // A stay tap whose drawer reopened before it finished closing never
      // ran its scroll; it must not run on a later close.
      afterCloseRef.current = null
      initialPathnameRef.current = pathname
    }
    wasOpenRef.current = isOpen
  }, [isOpen, pathname])

  if (!nav) return null

  const handleNavigate = () => {
    navigatedRef.current = true
    afterCloseRef.current = null
    setOpen?.(false)
  }

  const handleStay = (afterClose?: () => void) => {
    afterCloseRef.current = afterClose ?? null
    setOpen?.(false)
  }

  return (
    <DialogPortal>
      {/* The scrim keeps the panel's times. `!` because the overlay's own
          closing time sorts later in the stylesheet; reduced motion still
          wins, as its important rule is in the earlier base layer. */}
      <DialogOverlay className="animation-duration-(--motion-slow) data-[state=closed]:animation-duration-(--motion-base)!" />
      <DialogPrimitive.Content
        onCloseAutoFocus={(event) => {
          // If viewport was resized to tablet/desktop (>= 768px) or a navigation occurred,
          // prevent restoring focus to the mobile hamburger trigger (which is hidden/unmounted).
          const isDesktop =
            typeof window !== 'undefined' &&
            window.matchMedia?.('(min-width: 768px)').matches
          const hasNavigated =
            navigatedRef.current || pathname !== initialPathnameRef.current
          if (isDesktop || hasNavigated) {
            event.preventDefault()
          }
          // The page is scrollable again only once the drawer has closed.
          const afterClose = afterCloseRef.current
          afterCloseRef.current = null
          if (afterClose) window.requestAnimationFrame(afterClose)
        }}
        // `inset-y-0` alone, no `h-dvh`: the panel spans the same box as its
        // overlay (`inset-0`), the whole screen now the viewport covers it,
        // and clears the browser bars and the home indicator with
        // `safe-area-pb`. A dvh height can end above iOS 26's floating
        // address bar and leave a band of page under it.
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex flex-col bg-background outline-none',
          'animation-duration-(--motion-slow) ease-(--ease-enter) data-[state=closed]:animation-duration-(--motion-base) data-[state=closed]:ease-(--ease-exit)',
          'w-[min(320px,calc(100vw-48px))] safe-area-pt safe-area-pb safe-area-pl',
          'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left'
        )}
      >
        <DialogTitle className="sr-only">Navigation drawer</DialogTitle>
        <DialogDescription className="sr-only">
          Main site navigation
        </DialogDescription>
        <DialogClose
          aria-label="Close navigation"
          className="absolute top-[calc(env(safe-area-inset-top,0px)+1rem)] right-4 z-50 flex h-11 w-11 items-center justify-center rounded-sm text-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-5 w-5" />
        </DialogClose>
        {children(handleNavigate, handleStay)}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}
