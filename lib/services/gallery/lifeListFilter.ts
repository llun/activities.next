// Pure helpers for the owner Life list's Year and Country pick, shared by the
// page, its menus and the CSV export so all three read the query string the
// same way. No server imports: the menus are a client component.
import type { GalleryLifeListFilter } from '@/lib/services/gallery/galleryEntities'

const YEAR_PATTERN = /^\d{4}$/
const COUNTRY_PATTERN = /^[A-Za-z]{2}$/

type SearchValue = string | string[] | null | undefined

const first = (value: SearchValue) =>
  Array.isArray(value) ? value[0] : (value ?? undefined)

/** `?year=2026&country=gb` as a filter; anything malformed reads as "all". */
export const parseLifeListFilter = (params: {
  year?: SearchValue
  country?: SearchValue
}): GalleryLifeListFilter => {
  const year = first(params.year)
  const country = first(params.country)
  return {
    year: year && YEAR_PATTERN.test(year) ? Number(year) : null,
    country:
      country && COUNTRY_PATTERN.test(country) ? country.toUpperCase() : null
  }
}

const toYearDigits = (year: number) => `${year}`.padStart(4, '0')

/** The query string for a filter, "" for the whole list. */
export const toLifeListSearch = (filter: GalleryLifeListFilter): string => {
  const params = new URLSearchParams()
  // Four digits, as the parser reads them, even for a year before 1000.
  if (filter.year !== null) params.set('year', toYearDigits(filter.year))
  if (filter.country !== null) params.set('country', filter.country)
  const search = params.toString()
  return search ? `?${search}` : ''
}

export const LIFE_LIST_PATH = '/gallery/life-list'
export const LIFE_LIST_EXPORT_PATH = '/api/v1/gallery/life-list/export'

/** "life-list-2026-GB.csv", naming only what was picked. */
export const toLifeListCsvFileName = (filter: GalleryLifeListFilter) =>
  [
    'life-list',
    filter.year === null ? null : toYearDigits(filter.year),
    filter.country
  ]
    .filter((part) => part !== null)
    .join('-') + '.csv'
