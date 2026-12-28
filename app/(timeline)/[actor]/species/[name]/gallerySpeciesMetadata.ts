import type { Metadata } from 'next'

import {
  formatGalleryDate,
  pluralize
} from '@/lib/components/gallery/galleryCategories'
import { formatCountryNames } from '@/lib/components/gallery/galleryTaxonomy'
import { buildGalleryCardMetadata } from '@/lib/services/gallery/galleryCardMetadata'
import type {
  GalleryItemEntity,
  GalleryLifeListEntry
} from '@/lib/services/gallery/galleryEntities'
import { getGalleryCardImage } from '@/lib/services/gallery/galleryPicture'

/** The name a life list row goes by in the page's title. */
export const getSpeciesName = (entry: GalleryLifeListEntry): string =>
  entry.name ?? entry.scientificName ?? 'Unnamed subject'

export const getSpeciesTitle = (
  entry: GalleryLifeListEntry,
  ownerName: string
): string => `${getSpeciesName(entry)} · ${ownerName}'s life list`

/**
 * The title, description and picture of a species page's link preview. `entry`
 * and `items` must come from the logged-out audience: the count, the date, the
 * countries and the photo are then the same for a crawler, a follower and the
 * owner, and none of them can name a photo the public page hides.
 */
export const buildGallerySpeciesMetadata = ({
  entry,
  items,
  ownerName,
  siteName,
  origin,
  pageUrl
}: {
  entry: GalleryLifeListEntry
  /** The newest photos of the species; the first that can be shown is used. */
  items: readonly GalleryItemEntity[]
  ownerName: string
  siteName: string
  /** The actor's own origin, for relative media URLs. */
  origin: string
  /** The species page's public address. */
  pageUrl: string
}): Metadata => {
  const name = getSpeciesName(entry)
  let image: ReturnType<typeof getGalleryCardImage> = null
  for (const { attachment } of items) {
    image = getGalleryCardImage(
      attachment,
      origin,
      attachment.name?.trim() || name
    )
    if (image) break
  }
  return buildGalleryCardMetadata({
    title: getSpeciesTitle(entry, ownerName),
    description: [
      entry.name ? entry.scientificName : null,
      pluralize(entry.count, 'photo'),
      entry.firstSeenAt
        ? `first seen ${formatGalleryDate(entry.firstSeenAt)}`
        : null,
      formatCountryNames(entry.countryCodes),
      `by ${ownerName}`
    ]
      .filter(Boolean)
      .join(' · '),
    image,
    siteName,
    pageUrl
  })
}
