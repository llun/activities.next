import { Flag, Mountain } from 'lucide-react'
import { CSSProperties, FC } from 'react'

import {
  GEAR_TABLE_SCROLLER,
  STICKY_CLICKABLE_COLUMN,
  STICKY_HEAD_CELL
} from '@/app/(timeline)/fitness/gear/gearUi'
import { ANALYSIS_SERIES_COLOURS } from '@/lib/components/fitness/palette'
import { Section } from '@/lib/components/surface/Section'
import { TABLE_HEAD_ROW_CLASS } from '@/lib/components/surface/TableFrame'
import { cn } from '@/lib/utils'
import { type FitnessPaceUnit, formatFitnessPace } from '@/lib/utils/fitness'

import type { ActivitySplit } from './fitnessActivityMetrics'
import { formatDuration } from './fitnessChartData'

export type SplitColumnKey =
  | 'time'
  | 'distance'
  | 'speed'
  | 'power'
  | 'heartRate'
  | 'cadence'
  | 'gain'
  | 'grade'

const COLUMN_ORDER: SplitColumnKey[] = [
  'time',
  'distance',
  'speed',
  'power',
  'heartRate',
  'cadence',
  'gain',
  'grade'
]

const COLUMN_VALUE: Record<
  SplitColumnKey,
  (split: ActivitySplit) => number | null
> = {
  time: (split) => split.durationSeconds,
  distance: (split) => split.distanceMeters,
  speed: (split) => split.avgSpeedKmh,
  power: (split) => split.avgPower,
  heartRate: (split) => split.avgHeartRate,
  cadence: (split) => split.avgCadence,
  gain: (split) => split.gainMeters,
  grade: (split) => split.gradePercent
}

/**
 * The columns both tables show: every column that has a value in either one.
 * Laps and Climbs share it so their columns line up, the way the gear page's
 * tables do; a column neither table can fill (no power meter, no altitude) is
 * left out of both.
 */
export const getSplitColumns = (
  ...tables: ActivitySplit[][]
): SplitColumnKey[] =>
  COLUMN_ORDER.filter((column) =>
    tables.some((rows) =>
      rows.some((row) => COLUMN_VALUE[column](row) !== null)
    )
  )

const FIRST_COLUMN_WIDTH = 22

// A column's `sm`-up width, as a variable the `sm:w-(--col-w)` class reads, so a
// phone can size the column differently.
const widthStyle = (percent: number) =>
  ({ '--col-w': `${percent}%` }) as CSSProperties

interface SplitsTableProps {
  id: string
  title: string
  icon: typeof Flag
  meta: string
  firstHeader: string
  rows: ActivitySplit[]
  columns: SplitColumnKey[]
  /**
   * The figures that keep a column below `sm` (a 390px phone has room for
   * the name and two); the rest fold into a line under the name.
   */
  phoneColumns: SplitColumnKey[]
  /** Pace in this unit instead of speed, for runs, walks and swims. */
  paceUnit: FitnessPaceUnit | null
  selectedKey: string | null
  onSelect: (key: string) => void
  /** The highest average power across both tables, for the power bars. */
  peakPower: number
}

const SplitsTable: FC<SplitsTableProps> = ({
  id,
  title,
  icon,
  meta,
  firstHeader,
  rows,
  columns,
  phoneColumns,
  paceUnit,
  selectedKey,
  onSelect,
  peakPower
}) => {
  const columnWidth = (100 - FIRST_COLUMN_WIDTH) / Math.max(1, columns.length)
  const headers: Record<SplitColumnKey, string> = {
    time: 'Time',
    distance: 'Distance',
    speed: paceUnit ? 'Pace' : 'Speed',
    power: 'Power',
    heartRate: 'HR',
    cadence: 'Cadence',
    gain: 'Gain',
    grade: 'Grade'
  }
  const formatValue = (column: SplitColumnKey, value: number) => {
    switch (column) {
      case 'time':
        return formatDuration(Math.round(value))
      case 'distance':
        return `${(value / 1000).toFixed(1)} km`
      case 'speed':
        return paceUnit
          ? (formatFitnessPace(value > 0 ? 3600 / value : undefined, {
              unit: paceUnit
            }) ?? '–')
          : `${value.toFixed(1)} km/h`
      case 'power':
        return `${Math.round(value)} W`
      case 'heartRate':
      case 'cadence':
        return `${Math.round(value)}`
      case 'gain':
        return `${Math.round(value)} m`
      case 'grade':
        return `${value.toFixed(1)} %`
    }
  }
  const renderValue = (column: SplitColumnKey, split: ActivitySplit) => {
    const value = COLUMN_VALUE[column](split)
    if (value === null) return '–'
    if (column !== 'power') return formatValue(column, value)
    return (
      <>
        <span
          aria-hidden="true"
          className={cn(
            'mr-2 inline-block h-1.5 rounded-full align-middle opacity-80',
            ANALYSIS_SERIES_COLOURS.power.dot
          )}
          style={{ width: Math.round((value / peakPower) * 24) }}
        />
        {formatValue(column, value)}
      </>
    )
  }
  const onPhone = (column: SplitColumnKey) => phoneColumns.includes(column)
  // "5:02 · 31.2 km/h · 245 W · HR 152": the columns a phone hides, under the
  // name; a bare count says which figure it is.
  const foldedLine = (split: ActivitySplit) =>
    columns
      .filter((column) => !onPhone(column))
      .flatMap((column) => {
        const value = COLUMN_VALUE[column](split)
        if (value === null) return []
        const text = formatValue(column, value)
        return column === 'heartRate' || column === 'cadence'
          ? `${headers[column]} ${text}`
          : text
      })
      .join(' · ')

  return (
    <Section id={id} title={title} icon={icon} meta={meta}>
      <div className={GEAR_TABLE_SCROLLER}>
        {/* Below `sm` the table folds, as the gear lists do: the name and two
            figures keep their columns and the rest move under the name. */}
        <table className="w-full table-fixed text-sm tabular-nums sm:min-w-[720px]">
          <colgroup>
            <col
              className="sm:w-(--col-w)"
              style={widthStyle(FIRST_COLUMN_WIDTH)}
            />
            {columns.map((column) => (
              <col
                key={column}
                className={cn(
                  onPhone(column) ? 'w-20' : 'hidden sm:table-column',
                  'sm:w-(--col-w)'
                )}
                style={widthStyle(columnWidth)}
              />
            ))}
          </colgroup>
          <thead>
            <tr className={TABLE_HEAD_ROW_CLASS}>
              <th
                className={cn(
                  STICKY_CLICKABLE_COLUMN,
                  STICKY_HEAD_CELL,
                  'px-3 py-2.5 font-mono text-xs font-medium tracking-wide uppercase sm:px-4'
                )}
              >
                {firstHeader}
              </th>
              {columns.map((column) => (
                <th
                  key={column}
                  className={cn(
                    'px-3 py-2.5 text-right font-mono text-xs font-medium tracking-wide whitespace-nowrap uppercase',
                    !onPhone(column) && 'hidden sm:table-cell'
                  )}
                >
                  {headers[column]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((split) => {
              const isSelected = split.key === selectedKey
              const folded = foldedLine(split)
              return (
                <tr
                  key={split.key}
                  data-selected={isSelected ? 'true' : undefined}
                  className={cn(
                    'group cursor-pointer border-t hover:bg-muted',
                    isSelected && 'bg-muted'
                  )}
                  onClick={() => onSelect(split.key)}
                >
                  <td
                    className={cn(
                      STICKY_CLICKABLE_COLUMN,
                      'truncate px-3 py-3 align-middle sm:px-4',
                      isSelected && 'bg-muted'
                    )}
                  >
                    {/* A real button so the row is reachable by keyboard; the
                        row's own onClick is the pointer affordance. */}
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={(event) => {
                        event.stopPropagation()
                        onSelect(split.key)
                      }}
                      className="block max-w-full truncate text-left font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      {split.label}
                    </button>
                    {split.subline ? (
                      <div className="truncate text-xs text-muted-foreground">
                        {split.subline}
                      </div>
                    ) : null}
                    {folded ? (
                      <div className="font-mono text-xs whitespace-normal text-muted-foreground sm:hidden">
                        {folded}
                      </div>
                    ) : null}
                  </td>
                  {columns.map((column) => (
                    <td
                      key={column}
                      className={cn(
                        'px-3 py-3 text-right align-middle whitespace-nowrap',
                        column === 'power' && 'font-semibold',
                        !onPhone(column) && 'hidden sm:table-cell'
                      )}
                    >
                      {renderValue(column, split)}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Section>
  )
}

export interface ActivitySplitsTablesProps {
  laps: ActivitySplit[]
  climbs: ActivitySplit[]
  /** "6 · every 5 km": the Laps heading's note. */
  lapsMeta: string
  paceUnit: FitnessPaceUnit | null
  selectedKey: string | null
  onSelect: (key: string) => void
}

/**
 * The Laps and Climbs tables, laid out like the gear page's: a scroller with a
 * sticky first column (the name over a muted subline), right-aligned figures,
 * and rows that pick that stretch on the chart and the map. Below `sm` each
 * keeps the name, distance and time (Laps) or gain (Climbs) and folds the
 * other figures into a mono line under the name.
 */
export const ActivitySplitsTables: FC<ActivitySplitsTablesProps> = ({
  laps,
  climbs,
  lapsMeta,
  paceUnit,
  selectedKey,
  onSelect
}) => {
  if (laps.length === 0 && climbs.length === 0) return null
  const columns = getSplitColumns(laps, climbs)
  const peakPower = Math.max(
    1,
    ...[...laps, ...climbs].map((split) => split.avgPower ?? 0)
  )
  const shared = { columns, paceUnit, selectedKey, onSelect, peakPower }
  return (
    <>
      {laps.length > 0 ? (
        <SplitsTable
          id="laps"
          title="Laps"
          icon={Flag}
          meta={lapsMeta}
          firstHeader="Lap"
          rows={laps}
          phoneColumns={['distance', 'time']}
          {...shared}
        />
      ) : null}
      {climbs.length > 0 ? (
        <SplitsTable
          id="climbs"
          title="Climbs"
          icon={Mountain}
          meta={`${climbs.length} · found from elevation`}
          firstHeader="Climb"
          rows={climbs}
          phoneColumns={['distance', 'gain']}
          {...shared}
        />
      ) : null}
    </>
  )
}
