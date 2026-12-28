import type { Attachment } from '@/lib/types/domain/attachment'

// What a gallery photo looks like where nothing can cover it: a link preview
// card, and a life list row. No database or config import here.

const STILL_TYPES = /^image\/(?!gif$)/i

/** A still picture: not a video, and not an animated original. */
const isStillAttachment = (attachment: Pick<Attachment, 'mediaType'>) =>
  STILL_TYPES.test(attachment.mediaType)

/**
 * Whether the post behind a photo asks for a cover: it is marked sensitive,
 * has a content warning, or carries moderation labels. Such a photo is left out
 * where no cover can be drawn over it.
 */
export const isCoveredAttachment = (
  attachment: Pick<
    Attachment,
    'statusSensitive' | 'statusHasContentWarning' | 'statusBlueskyLabels'
  >
): boolean =>
  Boolean(attachment.statusSensitive) ||
  Boolean(attachment.statusHasContentWarning) ||
  Boolean(attachment.statusBlueskyLabels?.length)

/**
 * The small picture of a photo or video, or null when it has none: the stored
 * thumbnail, or the original of a still.
 */
export const getSmallPictureUrl = (
  attachment: Pick<Attachment, 'mediaType' | 'url' | 'thumbnailUrl'>
): string | null =>
  attachment.thumbnailUrl ||
  (isStillAttachment(attachment) ? attachment.url : null) ||
  null

const toAbsoluteUrl = (url: string, origin: string): string | null => {
  try {
    return new URL(url, origin).toString()
  } catch {
    return null
  }
}

export interface GalleryCardImage {
  url: string
  width?: number
  height?: number
  alt: string
}

/**
 * The picture of a link preview card: the full-size picture of a still (a link
 * preview wants more than the small thumbnail), the stored thumbnail of a video
 * or animation. Null when the photo is covered or there is nothing a crawler
 * can render.
 */
export const getGalleryCardImage = (
  attachment: Attachment | null | undefined,
  origin: string,
  alt: string
): GalleryCardImage | null => {
  if (!attachment || isCoveredAttachment(attachment)) return null
  const isStill = isStillAttachment(attachment)
  const source = isStill ? attachment.url : attachment.thumbnailUrl
  const url = source ? toAbsoluteUrl(source, origin) : null
  if (!url) return null
  const hasSize =
    isStill &&
    typeof attachment.width === 'number' &&
    typeof attachment.height === 'number' &&
    attachment.width > 0 &&
    attachment.height > 0
  return {
    url,
    ...(hasSize ? { width: attachment.width, height: attachment.height } : {}),
    alt
  }
}
