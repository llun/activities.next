import { Metadata } from 'next'

import { BackToHomeButton, ErrorPage } from '@/lib/components/error-page'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'

export const metadata: Metadata = {
  title: "We couldn't find that page"
}

export default function NotFound() {
  // Wrap in <main> for the page landmark. Signed out, and for an unmatched
  // URL, this is the page's only main; the (nosidebar) group has its own
  // not-found inside its layout's main. A notFound() inside the signed-in app
  // shell still renders this page within the shell's <main>, so that page
  // nests two (both with the id; the skip link reaches the outer one): a
  // known gap left for the navigation and shell work.
  return (
    <main id={MAIN_CONTENT_ID} className="outline-none">
      <ErrorPage code="404" actions={<BackToHomeButton />} />
    </main>
  )
}
