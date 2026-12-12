import { FC } from 'react'

import { FOCUS_RING_CLASS } from '@/lib/components/ui/focusRing'
import { cn } from '@/lib/utils'

/** The id every shell gives its `<main>`, which the skip link jumps to. */
export const MAIN_CONTENT_ID = 'main-content'

/**
 * The first stop for a keyboard: hidden until it takes focus, it jumps past the
 * sidebar or top bar to the page's `<main>`. A page with no main of that id
 * (none today) leaves the link inert, never broken.
 */
export const SkipLink: FC = () => (
  <a
    href={`#${MAIN_CONTENT_ID}`}
    className={cn(
      'bg-background text-foreground sr-only z-[100] rounded-md border border-input px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:top-2 focus:left-2',
      FOCUS_RING_CLASS
    )}
  >
    Skip to content
  </a>
)
