import { ErrorPage } from '@/lib/components/error-page'

// A notFound() under this group (an unknown OAuth client, say) renders here,
// inside the group layout's <main>, so this page adds no landmark of its own.
// It sets no metadata: Next applies a not-found file's metadata only when the
// whole route is a 404, so an in-page notFound() keeps the page's own title.
export default function NotFound() {
  return <ErrorPage code="404" />
}
