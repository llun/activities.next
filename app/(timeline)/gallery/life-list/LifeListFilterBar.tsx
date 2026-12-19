'use client'

import { Download } from 'lucide-react'
import { FC, useId } from 'react'

import { getCountryName } from '@/lib/components/gallery/galleryTaxonomy'
import { Button } from '@/lib/components/ui/button'
import { Label } from '@/lib/components/ui/label'
import { Select } from '@/lib/components/ui/select'
import type {
  GalleryLifeListFilter,
  GalleryLifeListFilters
} from '@/lib/services/gallery/galleryEntities'
import {
  LIFE_LIST_EXPORT_PATH,
  toLifeListCsvFileName,
  toLifeListSearch
} from '@/lib/services/gallery/lifeListFilter'

const ALL = 'all'

interface Props {
  filters: GalleryLifeListFilters
  onChange: (filter: GalleryLifeListFilter) => void
}

/** Countries by English name, a code with no known name by the code. */
const toCountryOptions = (codes: string[]) =>
  codes
    .map((code) => ({ code, name: getCountryName(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))

/**
 * The Life list's Year and Country menus and its Export CSV link. Each menu
 * lists only the years and countries with a sighting; the label sits inside
 * the control ("Year 2026").
 */
export const LifeListFilterBar: FC<Props> = ({ filters, onChange }) => {
  const yearId = useId()
  const countryId = useId()
  const current: GalleryLifeListFilter = {
    year: filters.year,
    country: filters.country
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full sm:w-44">
        <Label
          htmlFor={yearId}
          className="text-muted-foreground pointer-events-none absolute inset-y-0 left-3 font-normal"
        >
          Year
        </Label>
        <Select
          id={yearId}
          className="pl-13"
          value={filters.year === null ? ALL : `${filters.year}`}
          onChange={(event) =>
            onChange({
              ...current,
              year:
                event.target.value === ALL ? null : Number(event.target.value)
            })
          }
        >
          <option value={ALL}>All years</option>
          {filters.years.map((year) => (
            <option key={year} value={year}>
              {year}
            </option>
          ))}
        </Select>
      </div>
      <div className="relative w-full sm:w-60">
        <Label
          htmlFor={countryId}
          className="text-muted-foreground pointer-events-none absolute inset-y-0 left-3 font-normal"
        >
          Country
        </Label>
        <Select
          id={countryId}
          className="pl-19"
          value={filters.country ?? ALL}
          onChange={(event) =>
            onChange({
              ...current,
              country: event.target.value === ALL ? null : event.target.value
            })
          }
        >
          <option value={ALL}>All countries</option>
          {toCountryOptions(filters.countries).map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </Select>
      </div>
      <Button variant="outline" asChild>
        <a
          href={`${LIFE_LIST_EXPORT_PATH}${toLifeListSearch(current)}`}
          download={toLifeListCsvFileName(current)}
        >
          <Download aria-hidden="true" />
          Export CSV
        </a>
      </Button>
    </div>
  )
}
