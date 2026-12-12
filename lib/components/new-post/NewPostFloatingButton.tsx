'use client'

import { SquarePen } from 'lucide-react'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'

/**
 * The phone's New post button: a 56px orange keycap fixed bottom-right over
 * every signed-in page (below `md` only; the sidebar and rail carry it from
 * there). It floats with no scrim, so it keeps a shadow, like the toasts and
 * the scroll-to-top button. Toasts read `--new-post-fab-clearance`
 * (`app/globals.css`) to sit above it. A page with a sticky save bar
 * (`Frame stickyFooter`) has its own bottom bar, whose Save would sit under the
 * button, so the button hides there.
 */
export const NewPostFloatingButton: FC<{ onClick: () => void }> = ({
  onClick
}) => (
  <Button
    type="button"
    data-new-post-fab=""
    aria-label="New post"
    aria-keyshortcuts="n"
    onClick={onClick}
    className="fixed right-[calc(env(safe-area-inset-right,0px)+1rem)] bottom-[calc(env(safe-area-inset-bottom,0px)+1rem)] z-30 size-14 shadow-[shadow:inset_0_calc(var(--edge-w,2px)*-1)_0_var(--primary-edge),0_10px_15px_-3px_rgb(0_0_0/0.1),0_4px_6px_-4px_rgb(0_0_0/0.1)] md:hidden [html:has([data-sticky-footer])_&]:hidden [&_svg:not([class*='size-'])]:size-6"
  >
    <SquarePen aria-hidden="true" />
  </Button>
)
