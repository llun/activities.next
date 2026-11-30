import { Metadata } from 'next'

import { formatPlannedRouteFacts } from '@/lib/fitness/plannedRoute/summary'

import { SharedRouteView } from './sharedRouteView'

/**
 * What a token that resolves to nothing publishable gets: a generic title, the
 * same noindex, and no card, so a 404 does not describe the route it refuses.
 */
export const UNRESOLVED_SHARED_ROUTE_METADATA: Metadata = {
  title: 'Route',
  robots: { index: false, follow: false }
}

/**
 * The link-preview card for a public shared route: text only (there is no
 * preview image), and nothing the page itself does not show.
 */
export const buildSharedRouteMetadata = ({
  view,
  siteName
}: {
  view: SharedRouteView
  /** Instance display name, for `og:site_name`. */
  siteName: string
}): Metadata => {
  const title = view.name
  const description = formatPlannedRouteFacts(view)
  return {
    title,
    description,
    // A capability URL (the token is the secret), so it stays out of search
    // indexes; card crawlers read OpenGraph without consulting this.
    robots: { index: false, follow: false },
    openGraph: {
      type: 'website',
      title,
      description,
      // An empty og:site_name is worse than none.
      siteName: siteName.trim() || undefined,
      url: view.publicUrl
    }
  }
}
