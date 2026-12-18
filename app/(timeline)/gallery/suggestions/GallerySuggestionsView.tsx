import { Target } from 'lucide-react'
import { FC } from 'react'

import {
  GALLERY_CATEGORY_LABELS,
  formatGalleryDate
} from '@/lib/components/gallery/galleryCategories'
import { PageHeader } from '@/lib/components/page-header'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Section } from '@/lib/components/surface/Section'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import {
  TABLE_CELL_CLASS,
  TABLE_FIGURE_CELL_CLASS,
  TABLE_HEAD_ROW_CLASS,
  TableFrame
} from '@/lib/components/surface/TableFrame'
import type {
  SuggestionAccuracyMiss,
  SuggestionAccuracyReport
} from '@/lib/services/gallery/suggestionAccuracy'

interface Props {
  data: SuggestionAccuracyReport
}

const numberFormat = new Intl.NumberFormat('en-US')

/** A whole percent of `part` in `total`; null when there is no base. */
export const toSharePercent = (part: number, total: number): number | null =>
  total > 0 ? Math.round((part / total) * 100) : null

const formatShare = (part: number, total: number): string | null => {
  const percent = toSharePercent(part, total)
  return percent === null ? null : `${percent}%`
}

const HEAD_CELL_CLASS = `${TABLE_CELL_CLASS} font-medium`

/** A share as a meter bar beside its figure; the bar is decoration. */
const ShareCell: FC<{ part: number; total: number }> = ({ part, total }) => {
  const percent = toSharePercent(part, total) ?? 0
  return (
    <td className={TABLE_CELL_CLASS}>
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="bg-muted hidden h-1.5 min-w-16 flex-1 overflow-hidden rounded-full sm:block"
        >
          <span
            className="bg-primary block h-full rounded-full"
            style={{ width: `${percent}%` }}
          />
        </span>
        <span className="ml-auto w-10 text-right font-mono tabular-nums">
          {percent}%
        </span>
      </div>
    </td>
  )
}

const missReasonText = (
  miss: SuggestionAccuracyMiss,
  thresholdPercent: number
): string => {
  switch (miss.reason) {
    case 'broader':
      return 'Saved a broader group'
    case 'below-floor':
      return `Right, below your ${thresholdPercent}% floor`
    default:
      return 'Saved a different species'
  }
}

const suggestedText = (miss: SuggestionAccuracyMiss): string =>
  miss.reason === 'below-floor'
    ? `${miss.suggested.name}, ${miss.suggested.confidencePercent}%`
    : miss.suggested.name

// A save whose rank is not known yet shows no level: the reason column already
// says it was broader.
const savedText = (miss: SuggestionAccuracyMiss): string =>
  miss.saved.broaderRank && miss.saved.broaderRank !== 'broader'
    ? `${miss.saved.name} (${miss.saved.broaderRank})`
    : miss.saved.name

const takenText = (miss: SuggestionAccuracyMiss): string =>
  Number.isFinite(miss.takenAt)
    ? formatGalleryDate(new Date(miss.takenAt).toISOString())
    : '—'

const uncomparableText = (count: number): string =>
  count === 1
    ? "1 photo isn't in the percentages: its first suggestion or what you saved has only a common name, so it can't be compared."
    : `${numberFormat.format(count)} photos aren't in the percentages: their first suggestion or what you saved has only a common name, so they can't be compared.`

export const GallerySuggestionsView: FC<Props> = ({ data }) => (
  <div className="space-y-6">
    <PageHeader
      title="Suggestions"
      description="How often the species suggestions matched what you saved. Only you can see this."
    />
    {data.checked === 0 ? (
      <EmptyState icon={Target} title="Nothing to compare yet">
        Ask for subject suggestions on a photo and save its subject, and it
        shows here.
      </EmptyState>
    ) : (
      <>
        <StatStrip variant="summary" columns={4}>
          <StatCell
            label="Top suggestion right"
            value={formatShare(data.topRight, data.scored)}
          />
          <StatCell
            label="Right in top 3"
            value={formatShare(data.top3Right, data.scored)}
          />
          <StatCell
            label="Photos checked"
            value={numberFormat.format(data.checked)}
          />
          <StatCell
            label="No suggestion"
            value={numberFormat.format(data.noSuggestion)}
          />
        </StatStrip>

        {data.groups.length > 0 ? (
          <Section title="By group">
            <TableFrame aria-label="By group">
              <thead>
                <tr className={TABLE_HEAD_ROW_CLASS}>
                  <th scope="col" className={HEAD_CELL_CLASS}>
                    Group
                  </th>
                  <th scope="col" className={HEAD_CELL_CLASS}>
                    Photos
                  </th>
                  <th scope="col" className={`${HEAD_CELL_CLASS} sm:w-[30%]`}>
                    Top suggestion right
                  </th>
                  <th scope="col" className={`${HEAD_CELL_CLASS} sm:w-[30%]`}>
                    Right in top 3
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.groups.map((group) => (
                  <tr key={group.category} data-testid="suggestion-group-row">
                    <th
                      scope="row"
                      className={`${TABLE_CELL_CLASS} text-left font-normal`}
                    >
                      {GALLERY_CATEGORY_LABELS[group.category]}
                    </th>
                    <td className={TABLE_FIGURE_CELL_CLASS}>
                      {numberFormat.format(group.photos)}
                    </td>
                    <ShareCell part={group.topRight} total={group.photos} />
                    <ShareCell part={group.top3Right} total={group.photos} />
                  </tr>
                ))}
              </tbody>
            </TableFrame>
          </Section>
        ) : null}

        {data.scored > 0 ? (
          <Section title="Recent misses">
            {data.misses.length > 0 ? (
              <TableFrame aria-label="Recent misses">
                <thead>
                  <tr className={TABLE_HEAD_ROW_CLASS}>
                    <th
                      scope="col"
                      className={`${HEAD_CELL_CLASS} hidden sm:table-cell`}
                    >
                      Taken
                    </th>
                    <th scope="col" className={HEAD_CELL_CLASS}>
                      Suggested first
                    </th>
                    <th scope="col" className={HEAD_CELL_CLASS}>
                      You saved
                    </th>
                    <th
                      scope="col"
                      className={`${HEAD_CELL_CLASS} hidden sm:table-cell`}
                    >
                      <span className="sr-only">Why it missed</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.misses.map((miss) => (
                    <tr key={miss.mediaId} data-testid="suggestion-miss-row">
                      <td
                        className={`${TABLE_FIGURE_CELL_CLASS} hidden sm:table-cell`}
                      >
                        {takenText(miss)}
                      </td>
                      <td className={TABLE_CELL_CLASS}>
                        {suggestedText(miss)}
                        {/* The Taken and reason columns are hidden below
                          `sm`, so they sit under the suggestion there. */}
                        <span className="text-muted-foreground block text-xs sm:hidden">
                          <span className="font-mono tabular-nums">
                            {takenText(miss)}
                          </span>
                          {' · '}
                          {missReasonText(miss, data.thresholdPercent)}
                        </span>
                      </td>
                      <td className={TABLE_CELL_CLASS}>{savedText(miss)}</td>
                      <td
                        className={`${TABLE_CELL_CLASS} text-muted-foreground hidden sm:table-cell`}
                      >
                        {missReasonText(miss, data.thresholdPercent)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableFrame>
            ) : (
              <EmptyState icon={Target} title="No misses">
                Every top suggestion named the species you saved, at or above
                your floor.
              </EmptyState>
            )}
          </Section>
        ) : null}

        <p className="text-muted-foreground text-sm">
          Counts photos you asked for suggestions on and saved a subject. The
          percentages leave out photos with no suggestion.
          {data.uncomparable > 0
            ? ` ${uncomparableText(data.uncomparable)}`
            : null}
        </p>
      </>
    )}
  </div>
)
