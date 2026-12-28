import type { Metadata } from 'next'

import type { GalleryCardImage } from '@/lib/services/gallery/galleryPicture'
import { MEDIA_FILE_URL_PATH } from '@/lib/services/medias/mediaFileUrl'
import { getLocalAttachmentMediaPath } from '@/lib/services/statuses/statusPreview'

// An upload is stored under the server's own address. On a card it goes by the
// page's, so a page on a domain of its own never names the server's.
const onPageOrigin = (
  image: GalleryCardImage,
  pageUrl: string
): GalleryCardImage => {
  const mediaPath = getLocalAttachmentMediaPath(image.url)
  return mediaPath
    ? {
        ...image,
        url: `${new URL(pageUrl).origin}${MEDIA_FILE_URL_PATH}${mediaPath}`
      }
    : image
}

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
  const images = image ? [onPageOrigin(image, pageUrl)] : undefined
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
