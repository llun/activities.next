'use client'

import { FC, PointerEvent, RefObject, useEffect, useRef, useState } from 'react'

import { TRAINING_COLOURS } from '@/lib/components/fitness/palette'
import { roundAxisTicks } from '@/lib/fitness/axisTicks'
import type { TrainingTrendDay } from '@/lib/fitness/trainingLoad'
import {
  TRAINING_SPORT_GROUPS,
  type TrainingFormBand,
  type TrainingSportGroup,
  type TrainingWeek,
  trainingFormBand
} from '@/lib/fitness/trainingSummary'
import { cn } from '@/lib/utils'

// The design's brand and status colours where one fits, and the data palette
// for the rest. The status fills are dark surfaces in dark mode, so there the
// bars wear the lighter text step of the same colour. Every mark clears 3:1
// against the Frame in both themes (`TrainingCharts.contrast.test.ts`).
export const FORM_BAND_FILL: Record<TrainingFormBand, string> = {
  fresh: 'fill-info dark:fill-info-text',
  neutral: 'fill-muted-foreground',
  productive: 'fill-success dark:fill-success-text',
  overreaching: 'fill-destructive dark:fill-destructive-text'
}

export const FORM_BAND_SWATCH: Record<TrainingFormBand, string> = {
  fresh: 'bg-info dark:bg-info-text',
  neutral: 'bg-muted-foreground',
  productive: 'bg-success dark:bg-success-text',
  overreaching: 'bg-destructive dark:bg-destructive-text'
}

export const FORM_BAND_LABEL: Record<TrainingFormBand, string> = {
  fresh: 'Fresh',
  neutral: 'Neutral',
  productive: 'Productive',
  overreaching: 'Overreaching'
}

export const SPORT_FILL: Record<TrainingSportGroup, string> = {
  ride: 'fill-primary',
  run: 'fill-success dark:fill-success-text',
  walk: TRAINING_COLOURS.walk.fill,
  other: 'fill-muted-foreground'
}

export const SPORT_SWATCH: Record<TrainingSportGroup, string> = {
  ride: 'bg-primary',
  run: 'bg-success dark:bg-success-text',
  walk: TRAINING_COLOURS.walk.bg,
  other: 'bg-muted-foreground'
}

export const SPORT_LABEL: Record<TrainingSportGroup, string> = {
  ride: 'Ride',
  run: 'Run',
  walk: 'Walk',
  other: 'Other'
}

/** The two lines and the daily bars: what each is drawn and keyed with. */
export const TREND_MARKS = {
  fitness: { mark: 'stroke-primary-text', swatch: 'bg-primary-text' },
  fatigue: {
    mark: TRAINING_COLOURS.fatigue.stroke,
    swatch: TRAINING_COLOURS.fatigue.bg
  },
  load: { mark: TRAINING_COLOURS.load.fill, swatch: TRAINING_COLOURS.load.bg }
}

/** The faint area under the fitness line, which the line itself outlines. */
export const FITNESS_AREA = 'fill-primary/15'

const AXIS_WIDTH = 36
export const AXIS_TEXT = 'fill-muted-foreground font-mono text-[10px]'
const GRID = 'stroke-border'

/** The element's own width, kept up to date, so the charts draw at 1:1. */
const useWidth = (ref: RefObject<HTMLElement | null>) => {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.floor(entry.contentRect.width))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

const dayDate = (key: string) => new Date(`${key}T00:00:00Z`)

const MONTH_FORMAT = new Intl.DateTimeFormat('en-GB', {
  month: 'short',
  timeZone: 'UTC'
})
const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC'
})

export const formatDayKey = (key: string) => DAY_FORMAT.format(dayDate(key))

/** Indexes of the days that start a month, for the x axis. */
const monthStarts = (days: ReadonlyArray<{ date: string }>) =>
  days.flatMap((day, index) =>
    day.date.endsWith('-01')
      ? [{ index, label: MONTH_FORMAT.format(dayDate(day.date)) }]
      : []
  )

/** A whole number with its sign: `+6`, `0`, `-23`. */
export const formatSigned = (value: number) => {
  const rounded = Math.round(value)
  return rounded > 0 ? `+${rounded}` : `${rounded}`
}

const Legend: FC<{
  items: Array<{ label: string; swatch: string; line?: boolean }>
  className?: string
}> = ({ items, className }) => (
  <ul
    className={cn(
      'text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs',
      className
    )}
  >
    {items.map((item) => (
      <li key={item.label} className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className={cn(
            'inline-block',
            item.line ? 'h-0.5 w-3' : 'size-2.5',
            item.swatch
          )}
        />
        {item.label}
      </li>
    ))}
  </ul>
)

/**
 * Fitness (the 42-day average load, as an area), fatigue (the 7-day one) and
 * each day's load as thin bars, with form under them as one bar a day in its
 * band's colour. Pointing at a day reads out its numbers.
 */
export const FitnessFatigueChart: FC<{ days: TrainingTrendDay[] }> = ({
  days
}) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const width = useWidth(containerRef)
  const [hover, setHover] = useState<number | null>(null)

  const mainHeight = 200
  const formHeight = 80
  const axisHeight = 20
  const plotWidth = Math.max(0, width - AXIS_WIDTH)
  const step = days.length > 1 ? plotWidth / (days.length - 1) : plotWidth
  const xAt = (index: number) => AXIS_WIDTH + index * step

  // Fitness and fatigue set the axis. One long day's load can be ten times
  // either, so the daily bars get their own scale (the tallest bar fills the
  // plot) instead of flattening both lines; the readout gives the real load.
  const ticks = roundAxisTicks(
    0,
    Math.max(20, ...days.flatMap((day) => [day.fitness, day.fatigue]))
  )
  const top = ticks[ticks.length - 1]
  const yAt = (value: number) =>
    mainHeight - (Math.min(value, top) / top) * (mainHeight - 8)
  const loadTop = Math.max(1, ...days.map((day) => day.load))
  const loadY = (value: number) =>
    mainHeight - (value / loadTop) * (mainHeight - 8)

  const formTicks = roundAxisTicks(
    Math.min(-30, ...days.map((day) => day.form)),
    Math.max(20, ...days.map((day) => day.form))
  )
  const formBottom = formTicks[0]
  const formTop = formTicks[formTicks.length - 1]
  const formY = (value: number) =>
    4 + ((formTop - value) / (formTop - formBottom)) * (formHeight - 8)

  const fitnessLine = days
    .map(
      (day, index) => `${index ? 'L' : 'M'}${xAt(index)},${yAt(day.fitness)}`
    )
    .join('')
  const fatigueLine = days
    .map(
      (day, index) => `${index ? 'L' : 'M'}${xAt(index)},${yAt(day.fatigue)}`
    )
    .join('')
  const fitnessArea = days.length
    ? `${fitnessLine}L${xAt(days.length - 1)},${mainHeight}L${xAt(0)},${mainHeight}Z`
    : ''
  const barWidth = Math.max(1, Math.min(4, step * 0.45))
  const months = monthStarts(days)
  const hovered = hover === null ? null : days[hover]

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const index = Math.round((event.clientX - bounds.left - AXIS_WIDTH) / step)
    setHover(index >= 0 && index < days.length ? index : null)
  }

  const last = days[days.length - 1]
  const label = last
    ? `Fitness ${Math.round(last.fitness)}, fatigue ${Math.round(last.fatigue)} and form ${formatSigned(last.form)} on ${formatDayKey(last.date)}, over ${days.length} days.`
    : 'No days to show.'

  return (
    <div className="space-y-3">
      <div className="flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Legend
          items={[
            {
              label: 'Fitness (42-day load)',
              swatch: TREND_MARKS.fitness.swatch,
              line: true
            },
            {
              label: 'Fatigue (7-day load)',
              swatch: TREND_MARKS.fatigue.swatch,
              line: true
            },
            {
              label: 'Daily load (own scale)',
              swatch: TREND_MARKS.load.swatch
            }
          ]}
        />
        {hovered ? (
          <p className="text-muted-foreground font-mono text-xs tabular-nums">
            {formatDayKey(hovered.date)} · Fitness {Math.round(hovered.fitness)}{' '}
            · Fatigue {Math.round(hovered.fatigue)} · Form{' '}
            {formatSigned(hovered.form)} · Load {Math.round(hovered.load)}
          </p>
        ) : null}
      </div>
      <div ref={containerRef} className="w-full">
        {width > 0 ? (
          <svg
            role="img"
            aria-label={label}
            width={width}
            height={mainHeight + formHeight + axisHeight + 28}
            className="block touch-pan-y"
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHover(null)}
          >
            {ticks.map((tick) => (
              <g key={`y-${tick}`}>
                <line
                  x1={AXIS_WIDTH}
                  x2={width}
                  y1={yAt(tick)}
                  y2={yAt(tick)}
                  className={GRID}
                />
                <text
                  x={AXIS_WIDTH - 6}
                  y={yAt(tick) + 3}
                  textAnchor="end"
                  className={AXIS_TEXT}
                >
                  {tick}
                </text>
              </g>
            ))}
            {days.map((day, index) =>
              day.load > 0 ? (
                <rect
                  key={`load-${day.date}`}
                  x={xAt(index) - barWidth / 2}
                  y={loadY(day.load)}
                  width={barWidth}
                  height={mainHeight - loadY(day.load)}
                  className={TREND_MARKS.load.mark}
                />
              ) : null
            )}
            <path d={fitnessArea} className={FITNESS_AREA} />
            <path
              d={fitnessLine}
              className={cn('fill-none', TREND_MARKS.fitness.mark)}
              strokeWidth={2}
            />
            <path
              d={fatigueLine}
              className={cn('fill-none', TREND_MARKS.fatigue.mark)}
              strokeWidth={1.5}
            />

            <g transform={`translate(0, ${mainHeight + 28})`}>
              <text
                x={AXIS_WIDTH}
                y={-8}
                className="fill-foreground text-xs font-medium"
              >
                Form
              </text>
              {formTicks.map((tick) => (
                <g key={`form-${tick}`}>
                  <line
                    x1={AXIS_WIDTH}
                    x2={width}
                    y1={formY(tick)}
                    y2={formY(tick)}
                    className={GRID}
                    strokeDasharray={tick === 0 ? undefined : '3 3'}
                  />
                  <text
                    x={AXIS_WIDTH - 6}
                    y={formY(tick) + 3}
                    textAnchor="end"
                    className={AXIS_TEXT}
                  >
                    {tick}
                  </text>
                </g>
              ))}
              {days.map((day, index) => {
                const y0 = formY(0)
                const y1 = formY(day.form)
                return (
                  <rect
                    key={`form-${day.date}`}
                    x={xAt(index) - barWidth / 2}
                    y={Math.min(y0, y1)}
                    width={barWidth}
                    height={Math.max(1, Math.abs(y1 - y0))}
                    className={FORM_BAND_FILL[trainingFormBand(day.form)]}
                  />
                )
              })}
              {months.map((month) => (
                <text
                  key={`month-${month.index}`}
                  x={xAt(month.index)}
                  y={formHeight + 16}
                  textAnchor="middle"
                  className={AXIS_TEXT}
                >
                  {month.label}
                </text>
              ))}
            </g>
            {hover !== null ? (
              <line
                x1={xAt(hover)}
                x2={xAt(hover)}
                y1={0}
                y2={mainHeight + 28 + formHeight}
                className="stroke-foreground/60"
              />
            ) : null}
          </svg>
        ) : (
          <div style={{ height: mainHeight + formHeight + axisHeight + 28 }} />
        )}
      </div>
      <Legend
        className="justify-end"
        items={(
          ['fresh', 'neutral', 'productive', 'overreaching'] as const
        ).map((band) => ({
          label: FORM_BAND_LABEL[band],
          swatch: FORM_BAND_SWATCH[band]
        }))}
      />
    </div>
  )
}

/** Hours per week, stacked by sport. */
export const WeeklyVolumeChart: FC<{ weeks: TrainingWeek[] }> = ({ weeks }) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const width = useWidth(containerRef)
  const height = 150
  const plotWidth = Math.max(0, width - AXIS_WIDTH)
  const slot = weeks.length ? plotWidth / weeks.length : plotWidth
  const barWidth = Math.max(2, slot * 0.72)

  const totals = weeks.map((week) =>
    TRAINING_SPORT_GROUPS.reduce(
      (sum, group) => sum + (week.seconds[group] ?? 0),
      0
    )
  )
  const ticks = roundAxisTicks(
    0,
    Math.max(5, ...totals.map((total) => total / 3600))
  )
  const topHours = ticks[ticks.length - 1]
  const yAt = (hours: number) => height - (hours / topHours) * (height - 8)
  const groups = TRAINING_SPORT_GROUPS.filter((group) =>
    weeks.some((week) => (week.seconds[group] ?? 0) > 0)
  )

  const busiest = Math.max(0, ...totals)
  const label = `Hours per week over ${weeks.length} weeks; the busiest week had ${(busiest / 3600).toFixed(1)} hours.`

  return (
    <div className="space-y-3">
      <div ref={containerRef} className="w-full">
        {width > 0 ? (
          <svg
            role="img"
            aria-label={label}
            width={width}
            height={height + 4}
            className="block"
          >
            {ticks.map((tick) => (
              <g key={`y-${tick}`}>
                <line
                  x1={AXIS_WIDTH}
                  x2={width}
                  y1={yAt(tick)}
                  y2={yAt(tick)}
                  className={GRID}
                />
                <text
                  x={AXIS_WIDTH - 6}
                  y={yAt(tick) + 3}
                  textAnchor="end"
                  className={AXIS_TEXT}
                >
                  {`${tick}h`}
                </text>
              </g>
            ))}
            {weeks.map((week, index) => {
              let base = 0
              return (
                <g key={week.weekStart}>
                  <title>
                    {`Week of ${formatDayKey(week.weekStart)}: ${(totals[index] / 3600).toFixed(1)} h`}
                  </title>
                  {TRAINING_SPORT_GROUPS.map((group) => {
                    const hours = (week.seconds[group] ?? 0) / 3600
                    if (hours <= 0) return null
                    const y = yAt(base + hours)
                    const rect = (
                      <rect
                        key={group}
                        x={AXIS_WIDTH + index * slot + (slot - barWidth) / 2}
                        y={y}
                        width={barWidth}
                        height={yAt(base) - y}
                        className={SPORT_FILL[group]}
                      />
                    )
                    base += hours
                    return rect
                  })}
                </g>
              )
            })}
          </svg>
        ) : (
          <div style={{ height: height + 4 }} />
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Legend
          items={groups.map((group) => ({
            label: SPORT_LABEL[group],
            swatch: SPORT_SWATCH[group]
          }))}
        />
        <p className="text-muted-foreground text-xs">
          Hours per week · last {weeks.length} weeks
        </p>
      </div>
    </div>
  )
}
