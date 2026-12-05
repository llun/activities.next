'use client'

import { EyeOff } from 'lucide-react'
import { FC } from 'react'

import { BlurhashCanvas } from '@/lib/components/posts/BlurhashCanvas'
import type { Attachment } from '@/lib/types/domain/attachment'

interface Props {
  attachment: Pick<
    Attachment,
    'blurhash' | 'thumbnailUrl' | 'mediaType' | 'url'
  >
  /** When given, draws a centered EyeOff icon and clamped label over the scrim. */
  label?: string
}

/**
 * Blurred stand-in filling its positioned parent for a covered media tile or
 * card. With `label`, shows an EyeOff icon and two-line clamped label; without,
 * renders only the blurred background and dark scrim.
 */
export const MediaCoverTile: FC<Props> = ({ attachment, label }) => (
  <span className="absolute inset-0 flex items-center justify-center overflow-hidden bg-muted/20">
    {attachment.blurhash ? (
      <BlurhashCanvas
        blurhash={attachment.blurhash}
        className="absolute inset-0 size-full"
      />
    ) : attachment.thumbnailUrl || attachment.mediaType.startsWith('image') ? (
      <img
        src={attachment.thumbnailUrl || attachment.url}
        alt=""
        aria-hidden="true"
        className="absolute inset-0 size-full scale-125 object-cover blur-[36px]"
      />
    ) : null}
    <span className="absolute inset-0 bg-black/55" aria-hidden="true" />
    {label ? (
      <span className="relative flex max-w-full flex-col items-center gap-1 px-2 text-center text-white">
        <EyeOff className="size-5 shrink-0" aria-hidden="true" />
        <span className="line-clamp-2 text-xs font-semibold leading-tight break-words">
          {label}
        </span>
      </span>
    ) : null}
  </span>
)
