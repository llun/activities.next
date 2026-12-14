import { FC } from 'react'

import type { GalleryItemEntity } from '@/lib/services/gallery/galleryEntities'

import { GalleryAlbumThumb } from './GalleryAlbumThumb'

interface Props {
  title: string
  // The cover the viewer can see; without one the title stands alone.
  cover: GalleryItemEntity | null
  // "12 – 19 Sep 2026", empty when no photo is dated.
  dateRange: string
  // Set when the visible places are all in one country.
  countryName: string | null
  /** The cover is the page's likely largest contentful paint: reveal it without the hydration fade. */
  prioritizeCover?: boolean
  /**
   * The title's level: `h1` where the hero is the page's top (the public album
   * page), `h2` under a layout that already has the page's h1 (the Gallery
   * section's header).
   */
  titleAs?: 'h1' | 'h2'
}

/**
 * A cover with no focal point crops around its upper third (CSS 50% 33%):
 * the subject of a portrait or a bird on a branch sits above the centre far
 * more often than below it. Mastodon's focus runs -1..1 with y up, so
 * y = 0.34 is 33% from the top.
 */
export const HERO_DEFAULT_FOCUS = { x: 0, y: 0.34 }

/**
 * The top of an album page: the cover with the title and date range over it, or
 * a plain heading when no photo is visible. Shared by the owner's page and the
 * public one.
 */
export const GalleryAlbumHero: FC<Props> = ({
  title,
  cover,
  dateRange,
  countryName,
  prioritizeCover = false,
  titleAs: Title = 'h1'
}) => {
  const subtitle = dateRange
    ? `${dateRange}${countryName ? ` · ${countryName}` : ''}`
    : null

  if (!cover) {
    return (
      <div>
        <Title className="text-2xl font-semibold tracking-tight break-words sm:text-3xl">
          {title}
        </Title>
        {subtitle ? (
          <p className="text-muted-foreground mt-1 text-sm">{subtitle}</p>
        ) : null}
      </div>
    )
  }

  return (
    // 16:9 at every width. The crop follows the cover's focal point, or the
    // upper third without one, so the subject stays in the frame.
    <div className="bg-muted/40 relative aspect-video w-full overflow-hidden rounded-lg border">
      <GalleryAlbumThumb
        item={cover}
        loading="eager"
        quality="full"
        revealImmediately={prioritizeCover}
        defaultFocus={HERO_DEFAULT_FOCUS}
        showCoverLabel
      />
      <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/80 via-black/40 to-transparent p-4 text-white sm:p-6">
        {/* Clamped so a long title never runs off the top of the 16:9
            frame; the heading still holds the whole title. */}
        <Title
          title={title}
          className="line-clamp-2 text-xl font-semibold tracking-tight break-words sm:line-clamp-3 sm:text-3xl"
        >
          {title}
        </Title>
        {subtitle ? (
          <p className="mt-1 font-mono text-sm tabular-nums text-white/85">
            {subtitle}
          </p>
        ) : null}
      </div>
    </div>
  )
}
