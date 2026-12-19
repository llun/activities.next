'use client'

import { ListChecks } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, useTransition } from 'react'

import { GalleryLifeListTable } from '@/lib/components/gallery/GalleryLifeListTable'
import { getCountryName } from '@/lib/components/gallery/galleryTaxonomy'
import { PageHeader } from '@/lib/components/page-header'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import type {
  GalleryLifeListFilter,
  GalleryLifeListResponse
} from '@/lib/services/gallery/galleryEntities'
import {
  LIFE_LIST_PATH,
  toLifeListSearch
} from '@/lib/services/gallery/lifeListFilter'
import { cn } from '@/lib/utils'

import { LifeListFilterBar } from './LifeListFilterBar'

interface Props {
  data: GalleryLifeListResponse
}

/** "2025, Norway", naming only what was picked (no "in the …" to get wrong). */
const describePick = ({ year, country }: GalleryLifeListFilter) =>
  [
    year !== null ? `${year}` : null,
    country !== null ? (getCountryName(country) ?? country) : null
  ]
    .filter(Boolean)
    .join(', ')

export const GalleryLifeListView: FC<Props> = ({ data }) => {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const filters = data.filters
  // The menus show once anything has a year or a country to pick.
  const hasMenus =
    filters !== undefined &&
    (filters.years.length > 0 || filters.countries.length > 0)
  const isFiltered =
    filters !== undefined && (filters.year !== null || filters.country !== null)

  const pick = (filter: GalleryLifeListFilter) =>
    startTransition(() => {
      router.push(`${LIFE_LIST_PATH}${toLifeListSearch(filter)}`)
    })

  return (
    <div className="space-y-6">
      <PageHeader
        title="Life list"
        description="Every identified subject, first sighting first."
      />
      {hasMenus ? (
        <LifeListFilterBar
          key={`${filters.year}-${filters.country}`}
          filters={filters}
          onChange={pick}
        />
      ) : null}
      <div
        aria-busy={isPending}
        className={cn(
          'space-y-4 transition-opacity duration-150',
          isPending && 'opacity-60'
        )}
      >
        {data.entries.length > 0 ? (
          <>
            <GalleryLifeListTable data={data} linkSubjects />
            {hasMenus ? (
              <p className="text-muted-foreground text-sm">
                Years and countries list only those you have sightings in.
                {isFiltered
                  ? ' First seen and Where show the first sighting in your pick.'
                  : null}
                {filters.year !== null
                  ? ` A species counts as new in ${filters.year} when its first sighting ever is in that year.`
                  : null}
              </p>
            ) : null}
          </>
        ) : isFiltered ? (
          <EmptyState
            icon={ListChecks}
            title="No sightings for this pick"
            action={
              <Link
                href={LIFE_LIST_PATH}
                prefetch={false}
                className="text-primary-text text-sm underline-offset-4 hover:underline"
              >
                Show all years and countries
              </Link>
            }
          >
            Nothing on your life list matches {describePick(filters)}.
          </EmptyState>
        ) : (
          <EmptyState icon={ListChecks} title="No subjects yet">
            Name the subject of a photo in its details and it joins your life
            list.
          </EmptyState>
        )}
      </div>
    </div>
  )
}
