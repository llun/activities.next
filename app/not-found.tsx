import { Metadata } from 'next'

import { BackToHomeButton, ErrorPage } from '@/lib/components/error-page'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'

export const metadata: Metadata = {
  title: "We couldn't find that page"
}

export default function NotFound() {
  // Wrap in <main> for the page landmark: this is the page's only main for
  // an unmatched URL. The (nosidebar) and (timeline) groups have their own
  // not-found pages, which render inside their layouts and add a main only
  // where the layout has none.
  return (
    <main id={MAIN_CONTENT_ID} className="outline-none">
      <ErrorPage code="404" actions={<BackToHomeButton />} />
    </main>
  )
}
