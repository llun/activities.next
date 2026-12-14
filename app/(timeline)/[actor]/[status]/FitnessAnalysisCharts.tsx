import { type FC, type ReactNode } from 'react'

import { ZoneRow } from '@/lib/components/fitness/ZoneRow'
import {
  ANALYSIS_SERIES_COLOURS,
  type AnalysisSeriesKey
} from '@/lib/components/fitness/palette'
import { Frame } from '@/lib/components/surface/Frame'
import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import { Label } from '@/lib/components/ui/label'
import { Switch } from '@/lib/components/ui/switch'
import { cn } from '@/lib/utils'

import { type HeartRateZone, formatDuration } from './fitnessChartData'

export type AnalysisGraphKey = AnalysisSeriesKey

// How the selected graphs are drawn: `separate` stacks each into its own row of
// one chart frame; `combined` overlays them all in a single chart, each series
// scaled to its own range.
export type GraphDisplayMode = 'separate' | 'combined'

export const GRAPH_DISPLAY_MODES: Array<{
  id: GraphDisplayMode
  label: string
}> = [
  { id: 'separate', label: 'Separate' },
  { id: 'combined', label: 'Combined' }
]

// One colour per series lives in `lib/components/fitness/palette.ts` (a data
// palette the surface guard skips); `chipBorder` tints a selected picker chip
// with that same series colour.
export const ANALYSIS_GRAPH_STYLES = ANALYSIS_SERIES_COLOURS

// The time labels under a plot. `buildXAxisLabels` returns labels at equal
// fractions of the activity, so each one is placed at its own fraction of the
// plot's width: the first flush left, the last flush right (a label centred on
// either end would hang out of the frame) and the rest centred on their
// fraction. `justify-between` spread the label boxes evenly instead, which only
// puts a label under its time when every box is the same width — "0:00" and
// "1:13:46" are not, so the middle labels drifted by up to ~20px.
//
// Placing labels at their fractions costs the even gaps: the flush-right last
// label sits half its width inside its own fraction, so with five or more
// labels the one before it collides once the plot is under ~360px for
// mono "H:MM:SS" labels. `dropPenultimateWhenNarrow` hides that one label below
// 400px, measured on the label row itself (a container query, never the
// viewport: the plot can be narrow in a wide window).
export const ChartTimeLabels: FC<{
  labels: string[]
  dropPenultimateWhenNarrow?: boolean
  className?: string
}> = ({ labels, dropPenultimateWhenNarrow = false, className }) => {
  const lastIndex = labels.length - 1
  return (
    <div
      className={cn(
        '@container relative h-4 font-mono text-xs leading-4 tabular-nums text-muted-foreground',
        className
      )}
    >
      {labels.map((label, index) => {
        const isFirst = index === 0
        const isLast = index === lastIndex
        const isDroppedWhenNarrow =
          dropPenultimateWhenNarrow && lastIndex > 1 && index === lastIndex - 1
        return (
          <span
            key={index}
            data-testid="chart-time-label"
            className={cn(
              'absolute whitespace-nowrap',
              isFirst && 'left-0',
              !isFirst && isLast && 'right-0',
              !isFirst && !isLast && '-translate-x-1/2',
              isDroppedWhenNarrow && 'hidden @min-[400px]:block'
            )}
            style={
              isFirst || isLast
                ? undefined
                : { left: `${(index / lastIndex) * 100}%` }
            }
          >
            {label}
          </span>
        )
      })}
    </div>
  )
}

/**
 * One stream's on/off toggle, shared by Analysis and Compare. On: the swatch
 * is filled and the border takes the series colour. Off: the label stays at
 * full contrast (it is still a choice to read) and the swatch is an empty
 * ring, so the state never rests on a faded colour alone. `aria-pressed`
 * carries it for assistive tech.
 */
export const SeriesToggle: FC<{
  series: AnalysisSeriesKey
  pressed: boolean
  onToggle: () => void
  children: ReactNode
  className?: string
}> = ({ series, pressed, onToggle, children, className }) => {
  const colours = ANALYSIS_GRAPH_STYLES[series]
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onToggle}
      data-series={series}
      className={cn(
        'inline-flex h-8 items-center gap-2 rounded-md border bg-background px-3 font-mono text-sm font-medium tabular-nums text-foreground transition-colors pointer-coarse:min-h-10',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        pressed ? colours.chipBorder : 'border-input hover:bg-accent',
        className
      )}
    >
      <span
        aria-hidden="true"
        data-swatch={pressed ? 'filled' : 'empty'}
        className={cn(
          'size-2.5 shrink-0 rounded-full border-2',
          pressed
            ? cn(colours.dot, colours.chipBorder)
            : 'border-muted-foreground bg-transparent'
        )}
      />
      {children}
    </button>
  )
}

export interface GraphDisplayCardProps {
  mode: GraphDisplayMode
  onModeChange: (mode: GraphDisplayMode) => void
  /** The series the file has, in picker order. */
  options: Array<{ key: AnalysisGraphKey; label: string }>
  selectedKeys: AnalysisGraphKey[]
  onToggle: (key: AnalysisGraphKey) => void
  hint: string
  /**
   * Whether paused time is drawn, for an activity that has pauses; the
   * toggle is left out when this is absent.
   */
  showPauses?: boolean
  onShowPausesChange?: (show: boolean) => void
}

const GRAPH_DISPLAY_MODE_ITEMS = GRAPH_DISPLAY_MODES.map((entry) => ({
  value: entry.id,
  label: entry.label
}))

/**
 * The "Graph display" card: the Separate/Combined `SegmentedControl`, one
 * `SeriesToggle` per series, and under them the hint and, when the activity
 * paused, a "Show pauses" switch.
 */
export const GraphDisplayCard: FC<GraphDisplayCardProps> = ({
  mode,
  onModeChange,
  options,
  selectedKeys,
  onToggle,
  hint,
  showPauses,
  onShowPausesChange
}) => (
  <Frame className="space-y-2.5 bg-card px-4 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Graph display
      </p>
      <SegmentedControl
        size="sm"
        aria-label="Graph display mode"
        items={GRAPH_DISPLAY_MODE_ITEMS}
        value={mode}
        onValueChange={(value) => onModeChange(value as GraphDisplayMode)}
      />
    </div>
    <div className="flex flex-wrap gap-2">
      {options.map((option) => (
        <SeriesToggle
          key={option.key}
          series={option.key}
          pressed={selectedKeys.includes(option.key)}
          onToggle={() => onToggle(option.key)}
        >
          {option.label}
        </SeriesToggle>
      ))}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <p className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground">
        {hint}
      </p>
      {typeof showPauses === 'boolean' && onShowPausesChange ? (
        <div className="flex shrink-0 items-center gap-2">
          <Switch
            id="analysis-show-pauses"
            checked={showPauses}
            onCheckedChange={onShowPausesChange}
          />
          <Label
            htmlFor="analysis-show-pauses"
            className="cursor-pointer text-xs text-muted-foreground"
          >
            Show pauses
          </Label>
        </div>
      ) : null}
    </div>
  </Frame>
)

export interface HeartRateZonesPanelProps {
  zones: HeartRateZone[]
  /** The bounds' unit, bpm unless the zones are power zones. */
  unit?: string
}

/**
 * Time in each zone (heart rate or power): the stacked share bar, then one row
 * per zone with its name, range and time over a bar scaled to the zone with
 * the most time. Laid out on a grid so it fits a third of a desktop column.
 */
export const HeartRateZonesPanel: FC<HeartRateZonesPanelProps> = ({
  zones,
  unit = 'bpm'
}) => {
  const longest = Math.max(1, ...zones.map((zone) => zone.seconds))
  return (
    <div className="space-y-2.5">
      <div className="flex h-2 w-full gap-px overflow-hidden rounded-full">
        {zones.map((zone) => (
          // rawPct (unrounded sample share) keeps the stacked segments from
          // under/overflowing; pct is only for the displayed label.
          <div
            key={zone.name}
            title={`${zone.name} ${zone.pct}%`}
            style={{ width: `${zone.rawPct}%`, background: zone.color }}
          />
        ))}
      </div>
      <ul className="space-y-2">
        {zones.map((zone) => (
          <ZoneRow
            key={zone.name}
            zone={zone}
            unit={unit}
            trailing={formatDuration(zone.seconds)}
            barPercent={(zone.seconds / longest) * 100}
          />
        ))}
      </ul>
    </div>
  )
}
