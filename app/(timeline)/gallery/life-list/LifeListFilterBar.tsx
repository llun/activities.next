'use client'

import { Download } from 'lucide-react'
import { FC, useId, useState } from 'react'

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
  [...new Set(codes)]
    .map((code) => ({ code, name: getCountryName(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))

/**
 * The Life list's Year and Country menus and its Export CSV link. Each menu
 * lists only the years and countries with a sighting; the label sits inside
 * the control ("Year 2026").
 *
 * The pick is held here while the next page loads, so a second pick builds on
 * the first rather than on the page still on screen. Every page that arrives
 * (a new `filters` object, even one with the same pick, such as a redirect
 * back) puts the menus back to that page's pick.
 */
export const LifeListFilterBar: FC<Props> = ({ filters, onChange }) => {
  const yearId = useId()
  const countryId = useId()
  const toPagePick = (): GalleryLifeListFilter => ({
    year: filters.year,
    country: filters.country
  })
  const [current, setCurrent] = useState(toPagePick)
  const [page, setPage] = useState(filters)
  if (page !== filters) {
    setPage(filters)
    setCurrent(toPagePick())
  }
  const pick = (next: GalleryLifeListFilter) => {
    setCurrent(next)
    onChange(next)
  }
  // A kept pick past the row ceiling may not be in the lists; show it anyway.
  const years = [
    ...new Set([
      ...filters.years,
      ...(current.year === null ? [] : [current.year])
    ])
  ].sort((a, b) => b - a)
  const countries =
    current.country === null
      ? filters.countries
      : [...filters.countries, current.country]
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
          value={current.year === null ? ALL : `${current.year}`}
          onChange={(event) =>
            pick({
              ...current,
              year:
                event.target.value === ALL ? null : Number(event.target.value)
            })
          }
        >
          <option value={ALL}>All years</option>
          {years.map((year) => (
            <option key={year} value={year}>
              {year}
            </option>
          ))}
        </Select>
      </div>
      <div className="relative w-full sm:w-64">
        <Label
          htmlFor={countryId}
          className="text-muted-foreground pointer-events-none absolute inset-y-0 left-3 font-normal"
        >
          Country
        </Label>
        <Select
          id={countryId}
          className="pl-19"
          value={current.country ?? ALL}
          onChange={(event) =>
            pick({
              ...current,
              country: event.target.value === ALL ? null : event.target.value
            })
          }
        >
          <option value={ALL}>All countries</option>
          {toCountryOptions(countries).map(({ code, name }) => (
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
