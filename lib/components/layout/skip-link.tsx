'use client'

import { FC, MouseEvent } from 'react'

import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { FOCUS_RING_CLASS } from '@/lib/components/ui/focusRing'
import { cn } from '@/lib/utils'

/**
 * Moves focus to the page's `<main>`. The main is made focusable only while it
 * holds that focus: a permanent `tabIndex={-1}` would let a click on any plain
 * text focus the main, after which the keyboard no longer scrolls a pane inside
 * it (the landing page's columns, a message thread).
 */
export const focusMainContent = (): boolean => {
  const main = document.getElementById(MAIN_CONTENT_ID)
  if (!main) return false
  if (!main.hasAttribute('tabindex')) {
    main.setAttribute('tabindex', '-1')
    main.addEventListener('blur', () => main.removeAttribute('tabindex'), {
      once: true
    })
  }
  main.focus()
  return true
}

/**
 * The first stop for a keyboard: hidden until it takes focus, it jumps past the
 * sidebar or top bar to the page's `<main>`. Every `<main>` in the app carries
 * the id (`skipLinkTargets.test.ts`). It moves focus itself rather than
 * following the `#main-content` fragment, which would add a history entry that
 * a page's own Back button then spends.
 */
export const SkipLink: FC = () => (
  <a
    href={`#${MAIN_CONTENT_ID}`}
    onClick={(event: MouseEvent<HTMLAnchorElement>) => {
      if (focusMainContent()) event.preventDefault()
    }}
    className={cn(
      'bg-background text-foreground sr-only z-[100] rounded-md border border-input text-sm font-medium focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-3 focus:py-2',
      FOCUS_RING_CLASS
    )}
  >
    Skip to content
  </a>
)
