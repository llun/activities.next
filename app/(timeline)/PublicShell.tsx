import { FC, ReactNode } from 'react'

import { Modal } from '@/app/Modal'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/skip-link'
import { cn } from '@/lib/utils'

import { PendingProfileOverlay } from './PendingProfileNavigation'
import { PublicFooter } from './PublicFooter'
import { PublicTopBar } from './PublicTopBar'
import { PUBLIC_COLUMN_WIDTH_CLASS } from './publicColumn'

interface PublicShellProps {
  children: ReactNode
  // False leaves out the shared footer, for a page that prints its own (the
  // policy pages), so a logged-out visitor sees exactly one.
  footer?: boolean
}

/**
 * Public chrome for logged-out visitors on the federated reading surfaces
 * (single status, profiles, hashtags, and the terms of service and privacy
 * policy pages, which pass `footer={false}` and print their own): a slim top bar with sign-in CTAs and a
 * footer in place of the nav sidebar, with a narrow reading column that widens
 * below `md` to stay aligned with the full-bleed mobile feeds, and to the
 * signed-in content width on an activity page. This used
 * to live inline in the `(timeline)` layout, but the logged-out home route
 * renders a full-bleed landing instead, so the chrome moved into the sub-trees
 * that still need it (`[actor]/*`, `tags/*`, `(policies)/*`).
 */
export const PublicShell: FC<PublicShellProps> = ({
  children,
  footer = true
}) => (
  // min-h-dvh (dynamic viewport height) rather than min-h-screen/100vh so the
  // footer stays at the bottom without a mobile address-bar gap — same
  // rationale as the public error pages (lib/components/error-page.tsx).
  <div data-shell="public" className="group/shell flex min-h-dvh flex-col">
    <PublicTopBar />
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="flex flex-1 flex-col overflow-x-clip outline-none"
    >
      {/* Below `md` the reading column widens to the viewport: feed frames
          span the viewport themselves, and dropping the cap keeps the page's
          other content and chrome aligned with them between 680 and 767px.
          From `md` up it is the narrow reading column, or the content width
          on an activity page (`PUBLIC_COLUMN_WIDTH_CLASS`). */}
      <div
        className={cn(
          'mx-auto flex w-full flex-1 flex-col px-4 py-6',
          PUBLIC_COLUMN_WIDTH_CLASS
        )}
      >
        {children}
      </div>
      <PendingProfileOverlay variant="public" />
    </main>
    {/* Footer is a sibling of <main> (not nested in it) so its <footer> maps to
        the contentinfo landmark; main keeps flex-1 to pin it to the bottom on
        short pages. */}
    {footer ? <PublicFooter /> : null}
    <Modal />
  </div>
)
