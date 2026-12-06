'use client'

import {
  type FC,
  type KeyboardEvent,
  type PointerEvent,
  useMemo,
  useRef,
  useState
} from 'react'

import type { CompareFileColour } from '@/lib/components/fitness/palette'
import {
  COMPARE_METRIC_LABELS,
  COMPARE_METRIC_UNITS,
  type CompareMetric,
  type CompareTimeline
} from '@/lib/fitness/compareStreams'
import { cn } from '@/lib/utils'

import {
  formatAxisValue,
  formatMetricValue,
  formatSignedNumber
} from './compareFormat'

// Every row is drawn in one 1000×100 viewBox stretched to its box, with
// non-scaling strokes, so all rows share the x scale of the timeline's bins.
const VIEW_WIDTH = 1000
const VIEW_HEIGHT = 100
const PAD = 6
const TICK_COUNT = 5

export interface CompareChartFile {
  letter: string
  colour: CompareFileColour
}

interface RowDefinition {
  key: string
  label: string
  unit: string
  metric: CompareMetric
  /** One series per file; null for a file the row does not draw. */
  values: Array<Array<number | null> | null>
  /** Draws a zero line and centres the scale on it. */
  isDifference?: boolean
  summary?: string
}

const getRange = (
  series: Array<Array<number | null> | null>,
  zero: boolean
) => {
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const values of series) {
    if (!values) continue
    for (const value of values) {
      if (value === null) continue
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  if (!Number.isFinite(min)) return { min: 0, max: 1 }
  if (zero) {
    const extent = Math.max(Math.abs(min), Math.abs(max), 1)
    return { min: -extent, max: extent }
  }
  const pad = Math.max((max - min) * 0.08, 1)
  return { min: min - pad, max: max + pad }
}

const toPath = (
  values: Array<number | null>,
  range: { min: number; max: number }
): string => {
  const last = Math.max(1, values.length - 1)
  const height = VIEW_HEIGHT - PAD * 2
  let path = ''
  let drawing = false
  values.forEach((value, index) => {
    if (value === null) {
      drawing = false
      return
    }
    const x = (index / last) * VIEW_WIDTH
    const y = PAD + (1 - (value - range.min) / (range.max - range.min)) * height
    path += `${drawing ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`
    drawing = true
  })
  return path
}

interface Props {
  timeline: CompareTimeline
  files: CompareChartFile[]
  baselineIndex: number
  metrics: CompareMetric[]
  /** Adds a "Power difference" row (each file minus the baseline). */
  showPowerDifference: boolean
  /** Per metric, a short note for the row's header ("avg A 211 · B 218"). */
  rowSummaries?: Partial<Record<CompareMetric, string>>
}

/**
 * The Compare page's streams: one row per metric, one line per file in that
 * file's colour, a shared crosshair that follows the pointer (or the arrow
 * keys) through every row with each file's value and its difference from the
 * baseline.
 */
export const CompareStreamsChart: FC<Props> = ({
  timeline,
  files,
  baselineIndex,
  metrics,
  showPowerDifference,
  rowSummaries
}) => {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const plotRef = useRef<HTMLDivElement>(null)

  const rows = useMemo<RowDefinition[]>(() => {
    const list: RowDefinition[] = metrics
      .filter((metric) =>
        timeline.series[metric].some((series) =>
          series.values.some((value) => value !== null)
        )
      )
      .map((metric) => ({
        key: metric,
        label: COMPARE_METRIC_LABELS[metric],
        unit: COMPARE_METRIC_UNITS[metric],
        metric,
        values: timeline.series[metric].map((series) =>
          series.values.some((value) => value !== null) ? series.values : null
        ),
        summary: rowSummaries?.[metric]
      }))
    const power = timeline.series.power
    const base = power[baselineIndex]?.values
    if (showPowerDifference && base && base.some((value) => value !== null)) {
      const differences = power.map((series, index) =>
        index === baselineIndex || !series.values.some((v) => v !== null)
          ? null
          : series.values.map((value, bin) =>
              value === null || base[bin] === null
                ? null
                : value - (base[bin] as number)
            )
      )
      if (differences.some(Boolean)) {
        const insertAt = list.findIndex((row) => row.metric === 'power')
        list.splice(insertAt >= 0 ? insertAt + 1 : list.length, 0, {
          key: 'power-difference',
          label: 'Power difference',
          unit: `W vs ${files[baselineIndex]?.letter ?? 'A'}`,
          metric: 'power',
          values: differences,
          isDifference: true
        })
      }
    }
    return list
  }, [
    metrics,
    timeline,
    rowSummaries,
    showPowerDifference,
    baselineIndex,
    files
  ])

  const binCount = timeline.binCount
  const [domainStart, domainEnd] = timeline.domain
  // Bins are drawn at `bin / (binCount - 1)` across the plot, so the readout
  // names the same place the line and the cross are.
  const positionAt = (bin: number) =>
    domainStart + (bin / Math.max(1, binCount - 1)) * (domainEnd - domainStart)

  const ticks = Array.from({ length: TICK_COUNT }, (_, index) =>
    formatAxisValue(
      timeline.axis,
      domainStart + (index / (TICK_COUNT - 1)) * (domainEnd - domainStart)
    )
  )

  const moveTo = (index: number | null) => {
    if (index === null || binCount === 0) {
      setHoverIndex(null)
      return
    }
    setHoverIndex(Math.max(0, Math.min(binCount - 1, index)))
  }

  const onPointer = (event: PointerEvent<HTMLDivElement>) => {
    const plot = plotRef.current
    if (!plot || binCount === 0) return
    const rect = plot.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = (event.clientX - rect.left) / rect.width
    if (ratio < 0 || ratio > 1) {
      setHoverIndex(null)
      return
    }
    moveTo(Math.round(ratio * (binCount - 1)))
  }

  const describe = (index: number) => {
    const parts = [formatAxisValue(timeline.axis, positionAt(index))]
    for (const row of rows) {
      const values = row.values
        .map((series, fileIndex) => {
          const value = series?.[index]
          return value === null || value === undefined
            ? null
            : `${files[fileIndex].letter} ${formatMetricValue(row.metric, value)}`
        })
        .filter(Boolean)
      if (values.length > 0) parts.push(`${row.label}: ${values.join(', ')}`)
    }
    return parts.join('. ')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (binCount === 0) return
    const step = Math.max(1, Math.round(binCount / 100))
    let next: number | null = null
    if (event.key === 'ArrowRight') next = (hoverIndex ?? -step) + step
    else if (event.key === 'ArrowLeft') next = (hoverIndex ?? binCount) - step
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = binCount - 1
    else if (event.key === 'Escape') {
      setHoverIndex(null)
      return
    }
    if (next === null) return
    event.preventDefault()
    const clamped = Math.max(0, Math.min(binCount - 1, next))
    moveTo(clamped)
    setAnnouncement(describe(clamped))
  }

  if (rows.length === 0 || binCount === 0) return null

  const crossPercent =
    hoverIndex === null ? null : (hoverIndex / Math.max(1, binCount - 1)) * 100

  return (
    <div
      className="@container relative touch-pan-y rounded-lg border bg-background outline-none focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)]"
      role="group"
      aria-label="Streams chart. Use the left and right arrow keys to move through it."
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerMove={onPointer}
      onPointerDown={onPointer}
      // A tap keeps its readout (a touch pointer leaves as the finger lifts);
      // a tap elsewhere blurs the chart and clears it. A mouse or a hovering
      // pen clears it on leaving. A sideways drag scrubs instead of panning.
      onPointerLeave={(event) => {
        if (event.pointerType !== 'touch') setHoverIndex(null)
      }}
      onBlur={() => setHoverIndex(null)}
    >
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
      {rows.map((row, rowIndex) => {
        const range = getRange(row.values, Boolean(row.isDifference))
        const zeroY =
          PAD +
          (1 - (0 - range.min) / (range.max - range.min)) *
            (VIEW_HEIGHT - PAD * 2)
        return (
          <div
            key={row.key}
            className={cn(
              'relative px-4 pt-3 pb-2',
              rowIndex > 0 && 'border-t'
            )}
          >
            <div className="mb-1 flex items-baseline justify-between gap-3">
              <span className="text-sm font-semibold">{row.label}</span>
              <span className="min-w-0 truncate font-mono text-xs text-muted-foreground tabular-nums">
                {row.unit}
                {row.summary ? ` · ${row.summary}` : null}
              </span>
            </div>
            <div
              ref={rowIndex === 0 ? plotRef : undefined}
              className={cn(
                'relative',
                row.isDifference ? 'h-16' : 'h-24 @min-[640px]:h-28'
              )}
            >
              <svg
                viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
                preserveAspectRatio="none"
                className="absolute inset-0 size-full overflow-visible"
                aria-hidden="true"
              >
                {[0.25, 0.5, 0.75].map((share) => (
                  <line
                    key={share}
                    x1={0}
                    x2={VIEW_WIDTH}
                    y1={VIEW_HEIGHT * share}
                    y2={VIEW_HEIGHT * share}
                    className="stroke-border"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {row.isDifference ? (
                  <line
                    x1={0}
                    x2={VIEW_WIDTH}
                    y1={zeroY}
                    y2={zeroY}
                    className="stroke-muted-foreground"
                    strokeWidth={1}
                    strokeDasharray="4 3"
                    vectorEffect="non-scaling-stroke"
                  />
                ) : null}
                {row.values.map((values, fileIndex) =>
                  values ? (
                    <path
                      key={fileIndex}
                      d={toPath(values, range)}
                      fill="none"
                      className={files[fileIndex].colour.stroke}
                      strokeWidth={1.6}
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ) : null
                )}
                {crossPercent !== null ? (
                  <line
                    x1={(crossPercent / 100) * VIEW_WIDTH}
                    x2={(crossPercent / 100) * VIEW_WIDTH}
                    y1={0}
                    y2={VIEW_HEIGHT}
                    className="stroke-foreground/60"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                ) : null}
              </svg>
              {hoverIndex !== null && crossPercent !== null ? (
                <Readout
                  row={row}
                  files={files}
                  baselineIndex={baselineIndex}
                  index={hoverIndex}
                  percent={crossPercent}
                  position={
                    rowIndex === 0
                      ? formatAxisValue(timeline.axis, positionAt(hoverIndex))
                      : null
                  }
                />
              ) : null}
            </div>
          </div>
        )
      })}
      <div
        className="flex justify-between px-4 pb-3 font-mono text-[11px] text-muted-foreground tabular-nums"
        aria-hidden="true"
      >
        {ticks.map((tick, index) => (
          <span
            key={index}
            className={cn(
              index > 0 && index < TICK_COUNT - 1 && 'max-[480px]:hidden'
            )}
          >
            {tick}
          </span>
        ))}
      </div>
    </div>
  )
}

const Readout: FC<{
  row: RowDefinition
  files: CompareChartFile[]
  baselineIndex: number
  index: number
  percent: number
  position: string | null
}> = ({ row, files, baselineIndex, index, percent, position }) => {
  const base = row.values[baselineIndex]?.[index] ?? null
  const entries = row.values
    .map((series, fileIndex) => ({ fileIndex, value: series?.[index] ?? null }))
    .filter((entry) => row.values[entry.fileIndex] !== null)
  if (entries.length === 0) return null
  const onRight = percent < 60
  return (
    <div
      className="pointer-events-none absolute top-0 z-10 border bg-background px-2 py-1 font-mono text-[11px] leading-5 whitespace-nowrap tabular-nums"
      style={
        onRight
          ? { left: `calc(${percent}% + 10px)` }
          : { right: `calc(${100 - percent}% + 10px)` }
      }
      aria-hidden="true"
    >
      {position ? (
        <div className="text-muted-foreground">{position}</div>
      ) : null}
      {entries.map(({ fileIndex, value }) => (
        <div key={fileIndex} className="flex items-center gap-1.5">
          <span
            className={cn('inline-block size-2', files[fileIndex].colour.bg)}
          />
          <span>{files[fileIndex].letter}</span>
          {value === null ? (
            <span className="text-muted-foreground">no data</span>
          ) : row.isDifference ? (
            <span>{formatSignedNumber(value)} W</span>
          ) : (
            <>
              <span>{formatMetricValue(row.metric, value)}</span>
              {fileIndex !== baselineIndex && base !== null ? (
                <span className="text-muted-foreground">
                  {formatSignedNumber(
                    value - base,
                    row.metric === 'speed' ? 1 : 0
                  )}
                </span>
              ) : null}
            </>
          )}
        </div>
      ))}
    </div>
  )
}
