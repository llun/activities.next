import { Metadata } from 'next'

import { ErrorPage } from '@/lib/components/error-page'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'

export const metadata: Metadata = {
  title: "We couldn't find that page"
}

export default function NotFound() {
  // Wrap in <main> for the page landmark: this renders at the root boundary
  // (above the route-group layouts), so there is no parent <main> to nest with.
  return (
    <main id={MAIN_CONTENT_ID} className="outline-none">
      <ErrorPage code="404" />
    </main>
  )
}
