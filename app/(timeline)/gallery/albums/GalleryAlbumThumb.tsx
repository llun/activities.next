'use client'

import { FC } from 'react'

import { Media } from '@/lib/components/posts/media'
import { MediaCoverTile } from '@/lib/components/posts/media-cover-tile'
import { useAttachmentModeration } from '@/lib/components/preferences/useAttachmentModeration'
import type { GalleryItemEntity } from '@/lib/services/gallery/galleryEntities'
import { cn } from '@/lib/utils'

interface Props {
  item: GalleryItemEntity
  className?: string
  loading?: 'lazy' | 'eager'
  /**
   * `full` shows the full-size picture of a still image, for a large cover (the
   * stored thumbnail is small and goes soft when stretched). A video, an
   * animation or a media with no still keeps its thumbnail.
   */
  quality?: 'thumbnail' | 'full'
  /** Skip the blurhash paint gate for the page's likely LCP image. */
  revealImmediately?: boolean
  /**
   * Where the crop centres when the photo has no focal point of its own (a
   * Mastodon focus, -1..1 with y up). Left out, the centre.
   */
  defaultFocus?: { x: number; y: number }
  /**
   * A covered (sensitive) photo names why on its blurred stand-in, with an
   * icon. Off for small thumbnails, where the label cannot fit.
   */
  showCoverLabel?: boolean
}

const FULL_SIZE_TYPES = /^image\/(?!gif$)/

/** A gallery item as a cover-fitted square thumbnail (the still of a video). */
export const GalleryAlbumThumb: FC<Props> = ({
  item,
  className,
  loading = 'lazy',
  quality = 'thumbnail',
  revealImmediately,
  defaultFocus,
  showCoverLabel = false
}) => {
  const getAttachmentModeration = useAttachmentModeration()
  const moderation = getAttachmentModeration(item.attachment)
  if (moderation.hidden || moderation.mediaCover) {
    return (
      <span
        className={cn(
          'relative block h-full w-full overflow-hidden',
          className
        )}
      >
        <MediaCoverTile
          attachment={item.attachment}
          label={
            showCoverLabel
              ? (moderation.mediaCover?.label ?? 'Sensitive')
              : undefined
          }
        />
      </span>
    )
  }
  const attachment =
    item.attachment.thumbnailUrl &&
    !(quality === 'full' && FULL_SIZE_TYPES.test(item.attachment.mediaType))
      ? {
          ...item.attachment,
          mediaType: 'image/jpeg',
          url: item.attachment.thumbnailUrl
        }
      : item.attachment
  return (
    <Media
      attachment={
        defaultFocus && !attachment.focus
          ? { ...attachment, focus: defaultFocus }
          : attachment
      }
      loading={loading}
      revealImmediately={revealImmediately}
      className={cn('h-full w-full object-cover', className)}
    />
  )
}
