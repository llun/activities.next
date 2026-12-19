import { GALLERY_CATEGORY_LABELS } from '@/lib/components/gallery/galleryCategories'
import { getCountryName } from '@/lib/components/gallery/galleryTaxonomy'
import { toCsvRow } from '@/lib/services/exports/csv'
import type { GalleryLifeListResponse } from '@/lib/services/gallery/galleryEntities'

export const LIFE_LIST_CSV_HEADER = [
  'Number',
  'Name',
  'Scientific name',
  'Group',
  'First seen',
  'Country',
  'Place',
  'Photos'
]

// A spreadsheet runs a cell that starts with one of these as a formula. Names
// and places come from suggestions and geocoders as well as the owner, so a
// leading quote keeps every cell plain text.
const FORMULA_START = /^[=+\-@\t\r]/

const toCell = (value: string | null | undefined) =>
  value && FORMULA_START.test(value) ? `'${value}` : (value ?? null)

/**
 * The Life list as the owner's page shows it, one row per row of the table:
 * confirmed species numbered in order, other rows with no number.
 */
export const toLifeListCsv = (data: GalleryLifeListResponse): string => {
  let speciesNumber = 0
  const rows = data.entries.map((entry) => {
    const level = data.counts
      ? (entry.identificationLevel ?? 'unknown')
      : 'unknown'
    const number = level === 'species' ? `${++speciesNumber}` : null
    const countryCode = entry.firstCountryCode ?? null
    return toCsvRow([
      number,
      toCell(entry.name),
      toCell(entry.scientificName),
      entry.category ? GALLERY_CATEGORY_LABELS[entry.category] : null,
      entry.firstSeenAt ? entry.firstSeenAt.slice(0, 10) : null,
      countryCode ? (getCountryName(countryCode) ?? countryCode) : null,
      toCell(entry.firstPlaceName),
      `${entry.count}`
    ])
  })
  return [toCsvRow(LIFE_LIST_CSV_HEADER), ...rows].join('')
}
