import type { Metadata } from 'next'

import type { GalleryCardImage } from '@/lib/services/gallery/galleryPicture'

/**
 * The page and link preview tags of a gallery page that has a public address
 * (an album, a species). Every value must already be what a logged-out visitor
 * sees: nothing here checks.
 */
export const buildGalleryCardMetadata = ({
  title,
  description,
  image,
  siteName,
  pageUrl
}: {
  title: string
  description: string
  image: GalleryCardImage | null
  siteName: string
  pageUrl: string
}): Metadata => {
  const images = image ? [image] : undefined
  return {
    title,
    description,
    alternates: { canonical: pageUrl },
    openGraph: {
      type: 'website',
      title,
      description,
      // An operator can blank the instance name; an empty og:site_name is worse
      // than none, so drop the tag rather than emit it empty.
      siteName: siteName.trim() || undefined,
      url: pageUrl,
      images
    },
    twitter: {
      card: image ? 'summary_large_image' : 'summary',
      title,
      description,
      images
    }
  }
}
