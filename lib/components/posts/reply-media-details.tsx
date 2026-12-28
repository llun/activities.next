'use client'

import { ComponentProps, FC, useEffect, useState } from 'react'

import { getGallerySettings, getMedia } from '@/lib/client'
import { MediaDetailsDialog } from '@/lib/components/media-details/media-details-dialog'
import type { GallerySettingsEntity } from '@/lib/services/gallery/galleryEntities'
import type { MediaStorageSaveFileOutput } from '@/lib/services/medias/types'
import type { PostBoxAttachment } from '@/lib/types/domain/attachment'

interface Props extends Pick<
  ComponentProps<typeof MediaDetailsDialog>,
  'initialId' | 'onClose' | 'onSaved' | 'onMediaEdited' | 'ownerId'
> {
  /** The reply's attachments the server already has. */
  attachments: PostBoxAttachment[]
  decorativeIds: Record<string, boolean>
}

/**
 * The composer's Media details dialog for a reply, which uploads its media only
 * when it is described or sent: what the dialog needs is read as it opens.
 * What it saves goes to the media itself, so the reply sends it as it is.
 */
export const ReplyMediaDetails: FC<Props> = ({
  attachments,
  decorativeIds,
  ...dialog
}) => {
  const [loaded, setLoaded] = useState<{
    settings: GallerySettingsEntity | null
    media: Map<string, MediaStorageSaveFileOutput>
  } | null>(null)

  useEffect(() => {
    let active = true
    const media = new Map<string, MediaStorageSaveFileOutput>()
    void Promise.all([
      // As in the composer, neither read failing keeps a description back.
      getGallerySettings().catch(() => null),
      ...attachments.map(({ id }) =>
        getMedia(id).then(
          (entity) => void media.set(id, entity),
          () => undefined
        )
      )
    ]).then(([settings]) => {
      if (active) setLoaded({ settings: settings ?? null, media })
    })
    return () => {
      active = false
    }
    // Read once, for the media the dialog opened with.
  }, [])

  if (!loaded) return null
  return (
    <MediaDetailsDialog
      {...dialog}
      settings={loaded.settings}
      items={attachments.map((item) => ({
        id: item.id,
        mediaType: item.mediaType,
        url: item.url,
        posterUrl: item.posterUrl,
        width: item.width,
        height: item.height,
        pages: item.pages,
        description: item.name || loaded.media.get(item.id)?.description || '',
        decorative: decorativeIds[item.id] ?? false,
        details: loaded.media.get(item.id)?.details ?? null,
        focus: loaded.media.get(item.id)?.meta?.focus ?? null
      }))}
    />
  )
}
