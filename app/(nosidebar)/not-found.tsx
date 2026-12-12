import { Metadata } from 'next'

import { ErrorPage } from '@/lib/components/error-page'

export const metadata: Metadata = {
  title: "We couldn't find that page"
}

// A notFound() under this group (an unknown OAuth client, say) renders here,
// inside the group layout's <main>, so this page adds no landmark of its own.
export default function NotFound() {
  return <ErrorPage code="404" />
}
