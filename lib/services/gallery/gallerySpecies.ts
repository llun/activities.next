import type {
  GalleryLifeListEntry,
  GalleryLifeListResponse
} from '@/lib/services/gallery/galleryEntities'

// A species page lives at `/@user@domain/species/<slug>`, nested under the
// actor route like an album (see galleryAlbumUrls.ts). The slug is the
// scientific name, lowercased, with its spaces as hyphens:
// `fratercula-arctica`. No database or config import here: the profile's
// life list builds these links in the browser.

/**
 * The slug of a scientific name, or null for a blank one. Applied to a slug
 * from an address too, so `Fratercula%20Arctica` finds the same page.
 */
export const toSpeciesSlug = (
  scientificName: string | null | undefined
): string | null => {
  const slug = (scientificName ?? '')
    .normalize('NFC')
    .trim()
    .toLocaleLowerCase('en-US')
    .replace(/\s+/g, '-')
  return slug || null
}

/** The path of a species page, or null when the subject has no scientific name. */
export const getGallerySpeciesPath = ({
  handle,
  scientificName
}: {
  /** `@user@domain`, as the profile's links use it. */
  handle: string
  scientificName: string | null | undefined
}): string | null => {
  const slug = toSpeciesSlug(scientificName)
  return slug ? `/${handle}/species/${encodeURIComponent(slug)}` : null
}

export interface GalleryLifeListSpecies {
  entry: GalleryLifeListEntry
  /**
   * The entry's number among the list's confirmed species, as the life list
   * table numbers them; null for a subject not named to species, and for a
   * list cut short by the row ceiling, whose oldest sightings were not read.
   */
  liferNumber: number | null
}

/**
 * The life list entry a species page shows: the first whose scientific name
 * has this slug. The list is the one the visitor may see, so the number and
 * the dates are theirs too.
 */
export const findLifeListSpecies = (
  list: GalleryLifeListResponse,
  slug: string
): GalleryLifeListSpecies | null => {
  const wanted = toSpeciesSlug(slug)
  if (!wanted) return null
  let speciesNumber = 0
  for (const entry of list.entries) {
    const isSpecies =
      Boolean(list.counts) && entry.identificationLevel === 'species'
    if (isSpecies) speciesNumber++
    if (toSpeciesSlug(entry.scientificName) !== wanted) continue
    return {
      entry,
      liferNumber: isSpecies && !list.truncated ? speciesNumber : null
    }
  }
  return null
}
