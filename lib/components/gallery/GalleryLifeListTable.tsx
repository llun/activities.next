'use client'

import {
  ChevronRight,
  CircleHelp,
  Image as ImageIcon,
  Images,
  Layers,
  ListChecks,
  Sparkles
} from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { getGallerySubjectHref } from '@/lib/components/gallery/GallerySubjectCard'
import {
  GALLERY_CATEGORY_ICONS,
  GALLERY_CATEGORY_LABELS,
  formatGalleryDate
} from '@/lib/components/gallery/galleryCategories'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import { TABLE_HEAD_ROW_CLASS } from '@/lib/components/surface/TableFrame'
import { Badge } from '@/lib/components/ui/badge'
import type {
  GalleryLifeListEntry,
  GalleryLifeListResponse
} from '@/lib/services/gallery/galleryEntities'
import type { MediaSubjectCategory } from '@/lib/types/database/gallery'
import { focalPointToCssObjectPosition } from '@/lib/utils/focalPoint'

interface Props {
  data: GalleryLifeListResponse
  /** Link names to subject pages (owner pages). */
  linkSubjects?: boolean
  /**
   * The species page of a row, or null for a row without one (profile tab).
   * A row with a page links there; the others fall back to `onSelectSubject`.
   */
  getSpeciesHref?: (entry: GalleryLifeListEntry) => string | null
  /** Filter in place (profile tab). */
  onSelectSubject?: (key: string, label: string) => void
}

/**
 * The first sighting's photo, 44px square. One look for every row without a
 * picture, whatever the reason: none was stored, or it is not one to show.
 */
const FirstPhoto: FC<{ entry: GalleryLifeListEntry; name: string }> = ({
  entry,
  name
}) => (
  <span className="bg-muted text-muted-foreground flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-none">
    {entry.firstPhoto ? (
      <img
        src={entry.firstPhoto.url}
        alt={entry.firstPhoto.alt ?? `Photo of ${name}`}
        width={44}
        height={44}
        loading="lazy"
        decoding="async"
        className="size-full object-cover"
        style={{
          objectPosition: focalPointToCssObjectPosition(entry.firstPhoto.focus)
        }}
      />
    ) : (
      <ImageIcon className="size-4" aria-hidden="true" />
    )}
  </span>
)

const numberFormat = new Intl.NumberFormat('en-US')

/**
 * Confirmed species, subjects named only to a genus or family, and
 * unconfirmed subjects, first sighting first.
 */
export const GalleryLifeListTable: FC<Props> = ({
  data,
  linkSubjects = false,
  getSpeciesHref,
  onSelectSubject
}) => {
  const photos = data.entries.reduce((total, entry) => total + entry.count, 0)
  const counts = data.counts ?? { species: 0, groups: 0, unknown: data.total }
  const topCategories = (
    Object.entries(data.counts ? (data.countsByCategory ?? {}) : {}).map(
      ([category, value]) => [category, value.species]
    ) as [MediaSubjectCategory, number][]
  )
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
  let speciesNumber = 0
  const suffix = data.truncated ? '+' : ''
  // A list narrowed to a year counts that year's species and the ones new in
  // it; the whole list counts subjects not named to species instead.
  const year = data.filters?.year ?? null
  // The whole row is the way in: the name's link (or button) stretches over
  // the row, which tints on hover and ends in a chevron.
  const isRowAction =
    linkSubjects || Boolean(onSelectSubject) || Boolean(getSpeciesHref)
  const STRETCHED =
    'after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring/50'

  return (
    <div className="space-y-4">
      <StatStrip variant="summary" columns={4}>
        <StatCell
          label={year === null ? 'Species' : `Species in ${year}`}
          icon={ListChecks}
          value={`${numberFormat.format(counts.species)}${suffix}`}
        />
        {year === null ? (
          // Identified to a genus or family, never to a species: "Groups" read
          // as a count of categories.
          <StatCell
            label="Not to species"
            icon={Layers}
            value={`${numberFormat.format(counts.groups)}${suffix}`}
          />
        ) : (
          <StatCell
            label={`New in ${year}`}
            icon={Sparkles}
            // Past the row ceiling first sightings are not known: no figure.
            value={
              data.truncated
                ? '—'
                : numberFormat.format(data.filters?.newSpecies ?? 0)
            }
          />
        )}
        <StatCell
          label="Unconfirmed"
          icon={CircleHelp}
          value={`${numberFormat.format(counts.unknown)}${suffix}`}
        />
        <StatCell
          label="Photos"
          icon={Images}
          value={`${numberFormat.format(photos)}${suffix}`}
        />
      </StatStrip>
      {topCategories.length > 0 ? (
        <StatStrip variant="summary" columns={topCategories.length as 1 | 2}>
          {topCategories.map(([category, count]) => (
            <StatCell
              key={category}
              label={GALLERY_CATEGORY_LABELS[category]}
              icon={GALLERY_CATEGORY_ICONS[category]}
              value={numberFormat.format(count)}
            />
          ))}
        </StatStrip>
      ) : null}

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <caption className="sr-only">
            Subjects, identified to species or not, first sighting first
          </caption>
          <thead>
            <tr className={TABLE_HEAD_ROW_CLASS}>
              <th
                scope="col"
                className="w-10 px-2 py-2 font-medium sm:w-12 sm:px-3"
              >
                #
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Name
              </th>
              <th
                scope="col"
                className="hidden px-3 py-2 font-medium sm:table-cell"
              >
                Scientific name
              </th>
              <th
                scope="col"
                className="hidden px-3 py-2 font-medium sm:table-cell"
              >
                First seen
              </th>
              <th
                scope="col"
                className="hidden px-3 py-2 font-medium sm:table-cell"
              >
                Where
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Photos
              </th>
              {isRowAction ? (
                <th scope="col" className="w-8 px-0 py-2">
                  <span className="sr-only">Open</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y">
            {data.entries.map((entry) => {
              const level = data.counts
                ? (entry.identificationLevel ?? 'unknown')
                : 'unknown'
              const ordinal = level === 'species' ? ++speciesNumber : null
              const rankLabel =
                level === 'group' && entry.taxonRank
                  ? entry.taxonRank[0] + entry.taxonRank.slice(1).toLowerCase()
                  : 'Unconfirmed'
              const name = entry.name ?? entry.scientificName ?? 'Unnamed'
              const speciesHref = linkSubjects
                ? null
                : (getSpeciesHref?.(entry) ?? null)
              const hasAction =
                linkSubjects || speciesHref !== null || Boolean(onSelectSubject)
              return (
                <tr
                  key={entry.key}
                  data-testid="life-list-row"
                  className={
                    hasAction
                      ? 'relative transition-colors hover:bg-muted/60'
                      : undefined
                  }
                >
                  <td className="text-muted-foreground px-2 py-2 font-mono tabular-nums sm:px-3">
                    {ordinal ?? (
                      <>
                        <span aria-hidden="true">–</span>
                        <span className="sr-only">Not a confirmed species</span>
                      </>
                    )}
                  </td>
                  <td className="px-3 py-2 font-medium">
                    <div className="flex items-center gap-3">
                      <FirstPhoto entry={entry} name={name} />
                      <div className="min-w-0">
                        {linkSubjects ? (
                          <Link
                            href={getGallerySubjectHref(entry.key)}
                            prefetch={false}
                            className={STRETCHED}
                          >
                            {name}
                          </Link>
                        ) : speciesHref ? (
                          <Link
                            href={speciesHref}
                            prefetch={false}
                            className={STRETCHED}
                          >
                            {name}
                          </Link>
                        ) : onSelectSubject ? (
                          <button
                            type="button"
                            className={`text-left font-medium ${STRETCHED}`}
                            onClick={() => onSelectSubject(entry.key, name)}
                          >
                            {name}
                          </button>
                        ) : (
                          name
                        )}
                        {level !== 'species' ? (
                          <Badge className="ml-2">{rankLabel}</Badge>
                        ) : entry.isNew ? (
                          <Badge tone="primary" className="ml-2">
                            New
                          </Badge>
                        ) : null}
                        {/* The Scientific name, First seen and Where columns are
                        hidden below `sm`, so the scientific name, the date
                        and place sit under the name and Photos stays on
                        screen. */}
                        {entry.name && entry.scientificName ? (
                          <span className="text-muted-foreground block text-xs font-normal italic sm:hidden">
                            {entry.scientificName}
                          </span>
                        ) : null}
                        <span className="text-muted-foreground block text-xs font-normal sm:hidden">
                          First seen{' '}
                          <span className="font-mono tabular-nums">
                            {formatGalleryDate(entry.firstSeenAt)}
                          </span>
                          {entry.firstPlaceName
                            ? ` · ${entry.firstPlaceName}`
                            : ''}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td className="text-muted-foreground hidden px-3 py-2 italic sm:table-cell">
                    {entry.name ? (entry.scientificName ?? '') : ''}
                  </td>
                  <td className="text-muted-foreground hidden px-3 py-2 font-mono whitespace-nowrap tabular-nums sm:table-cell">
                    {formatGalleryDate(entry.firstSeenAt)}
                  </td>
                  <td className="text-muted-foreground hidden px-3 py-2 sm:table-cell">
                    {entry.firstPlaceName ?? (
                      <>
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">No place</span>
                      </>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    {entry.count}
                  </td>
                  {isRowAction ? (
                    <td className="text-muted-foreground w-8 py-2 pr-3 pl-0">
                      {hasAction ? (
                        <ChevronRight className="size-4" aria-hidden="true" />
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {data.truncated ? (
        <p className="text-muted-foreground text-xs">
          Showing the most recent part of a large gallery. Counts are a lower
          bound.
          {year !== null
            ? ' New tags are left out, as the oldest sightings were not read.'
            : null}
        </p>
      ) : null}
    </div>
  )
}
