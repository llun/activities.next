import type { Metadata } from 'next'

import { truncatePreviewDescription } from '@/lib/services/statuses/statusPreview'

interface Params {
  /** The visited domain's name (`getDomainDisplayName`). */
  name: string
  /** Its description, or the front page's own sentence (`getLandingLine`). */
  description: string
  /** The origin of the visited domain, whose front page this is. */
  baseUrl: string
  /** The app icon, from `getVisitedBrandAssetSrc('/icon-512.png')`. */
  iconSrc: string
}

/**
 * The title, description and link preview of the signed-out front page: the
 * domain itself, with the app icon as the small card's picture. It shows no
 * post, because the posts on the page change and may be taken down.
 */
export const buildLandingMetadata = ({
  name,
  description,
  baseUrl,
  iconSrc
}: Params): Metadata => {
  const card = {
    title: name,
    description: truncatePreviewDescription(description),
    images: [
      {
        url: new URL(iconSrc, baseUrl).toString(),
        width: 512,
        height: 512,
        alt: name
      }
    ]
  }
  return {
    // The root layout's template would add the same name again.
    title: { absolute: name },
    description: card.description,
    openGraph: { type: 'website', siteName: name, url: baseUrl, ...card },
    twitter: { card: 'summary', ...card }
  }
}
