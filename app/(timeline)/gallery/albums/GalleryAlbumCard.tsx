'use client'

import { Folder, Lock, ShieldCheck } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { Badge } from '@/lib/components/ui/badge'
import type { GalleryAlbumCardEntity } from '@/lib/services/gallery/galleryAlbumEntities'
import { cn } from '@/lib/utils'

import { GalleryAlbumThumb } from './GalleryAlbumThumb'
import { getAlbumCardMeta } from './galleryAlbumsUi'

interface Props {
  album: GalleryAlbumCardEntity
  /** Where the card goes; the owner's album page unless given. */
  href?: string
}

// One tile fills the cover; two put the second one in a full-height column;
// three are the cover and two stacked squares.
const getTileClassNames = (count: number): string[] => {
  if (count <= 1) return ['col-span-3 row-span-2']
  if (count === 2) return ['col-span-2 row-span-2', 'col-span-1 row-span-2']
  return ['col-span-2 row-span-2', 'col-span-1', 'col-span-1']
}

export const GalleryAlbumCard: FC<Props> = ({ album, href }) => {
  const tiles = album.previews.slice(0, 3)
  const tileClassNames = getTileClassNames(tiles.length)

  return (
    <Link
      // Per-row links to per-user pages: no prefetch for every card.
      href={href ?? `/gallery/albums/${encodeURIComponent(album.id)}`}
      prefetch={false}
      className="group focus-visible:outline-primary block min-w-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <div className="bg-muted/40 relative grid aspect-[3/2] grid-cols-3 grid-rows-2 gap-0.5 overflow-hidden rounded-lg border">
        {tiles.length === 0 ? (
          <span
            aria-hidden="true"
            className="text-muted-foreground col-span-3 row-span-2 flex items-center justify-center"
          >
            <Folder className="size-8" />
          </span>
        ) : (
          tiles.map((item, index) => (
            <span
              key={item.mediaId}
              className={cn('block min-h-0 min-w-0', tileClassNames[index])}
            >
              <GalleryAlbumThumb
                item={item}
                className="transition-transform duration-200 group-hover:scale-[1.02]"
              />
            </span>
          ))
        )}
        {/* Private is a lock on the cover's corner, so the title keeps the
            card's whole width. */}
        {album.visibility === 'private' ? (
          <span
            data-testid="album-private-marker"
            title="Private: only you can see it"
            className="absolute top-1.5 left-1.5 grid size-6 place-items-center rounded-full bg-black/60 text-white"
          >
            <Lock className="size-3.5" aria-hidden="true" />
          </span>
        ) : null}
      </div>
      <div className="mt-2 min-w-0">
        <h3 className="line-clamp-2 text-sm font-semibold break-words group-hover:underline">
          {album.title}
          {album.visibility === 'private' ? (
            <span className="sr-only">, private</span>
          ) : null}
        </h3>
        <p className="text-muted-foreground text-xs">
          {getAlbumCardMeta(album)}
        </p>
        {album.hiddenPlaceCount > 0 ? (
          <Badge
            tone="success"
            className="mt-1 max-w-full"
            title="Places are hidden from visitors"
          >
            <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">Places hidden</span>
          </Badge>
        ) : null}
      </div>
    </Link>
  )
}
