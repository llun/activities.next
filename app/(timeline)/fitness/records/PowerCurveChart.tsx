'use client'

import {
  FC,
  KeyboardEvent,
  PointerEvent,
  RefObject,
  useEffect,
  useRef,
  useState
} from 'react'

import { formatEffortDuration } from '@/app/(timeline)/[actor]/[status]/ActivityBestEfforts'
import type { PowerCurvePoint } from '@/lib/fitness/bestEfforts'

const AXIS_WIDTH = 40
const AXIS_TEXT = 'fill-muted-foreground font-mono text-[10px]'
const GRID = 'stroke-border'
const HEIGHT = 220
const X_AXIS = 20

/** The duration ticks, kept to the ones inside the curve. */
const TICKS = [1, 5, 60, 300, 1200, 3600, 10800]

/** The element's own width, kept up to date, so the chart draws at 1:1. */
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

/** A curve duration exactly: "45 s", "1 min 30 s", "7 min", "1 h 30 min". */
export const formatCurveDuration = (seconds: number): string => {
  if (seconds < 60) return `${seconds} s`
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  return [
    hours ? `${hours} h` : null,
    minutes ? `${minutes} min` : null,
    rest ? `${rest} s` : null
  ]
    .filter(Boolean)
    .join(' ')
}

/** 250, 500, 750... a round top for the watts axis. */
const niceTop = (value: number) => Math.max(100, Math.ceil(value / 250) * 250)

/**
 * The best average power for every stored duration, on a log time axis: the
 * picked range as a line in the brand colour and, when the range is not all
 * time, the all-time curve dashed under it. The 20-minute point, which the
 * FTP estimate reads, is marked. Pointing at the chart reads out a duration;
 * with the keyboard, the arrow keys step through the durations (Home and End
 * jump to the ends), and a screen reader also gets every point as a list.
 */
export const PowerCurveChart: FC<{
  curve: PowerCurvePoint[]
  allTime: PowerCurvePoint[] | null
  rangeLabel: string
}> = ({ curve, allTime, rangeLabel }) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const width = useWidth(containerRef)
  const [hover, setHover] = useState<number | null>(null)
  // Only a keyboard step is announced, through its own always-live region, so
  // moving a pointer over the chart (even after a click focused it) does not
  // queue an announcement per duration, and the first key press is not lost to
  // a region turning live in the same update.
  const [keyboard, setKeyboard] = useState(false)

  const points = [...curve, ...(allTime ?? [])]
  const maxSeconds = Math.max(2, ...points.map((point) => point.seconds))
  const top = niceTop(Math.max(0, ...points.map((point) => point.watts)))
  const plotWidth = Math.max(0, width - AXIS_WIDTH - 8)
  const logMax = Math.log(maxSeconds)
  const xAt = (seconds: number) =>
    AXIS_WIDTH + (Math.log(Math.max(1, seconds)) / logMax) * plotWidth
  const yAt = (watts: number) => 8 + (1 - watts / top) * (HEIGHT - 16)
  const path = (series: PowerCurvePoint[]) =>
    series
      .map(
        (point, index) =>
          `${index ? 'L' : 'M'}${xAt(point.seconds)},${yAt(point.watts)}`
      )
      .join('')

  // On a narrow chart the long-duration ticks crowd together: keep a tick
  // only when it clears the last one kept.
  const ticks: number[] = []
  for (const tick of TICKS) {
    if (tick > maxSeconds) break
    const last = ticks[ticks.length - 1]
    if (last === undefined || xAt(tick) - xAt(last) >= 44) ticks.push(tick)
  }
  const twenty = curve.find((point) => point.seconds === 1200)
  const hovered = hover === null ? null : curve[hover]
  const hoveredAllTime =
    hovered && allTime
      ? allTime.find((point) => point.seconds === hovered.seconds)
      : undefined

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    setKeyboard(false)
    if (curve.length === 0 || plotWidth <= 0) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - bounds.left
    let nearest = 0
    curve.forEach((point, index) => {
      if (
        Math.abs(xAt(point.seconds) - x) <
        Math.abs(xAt(curve[nearest].seconds) - x)
      ) {
        nearest = index
      }
    })
    setHover(nearest)
  }

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (curve.length === 0) return
    const last = curve.length - 1
    const current = hover ?? -1
    let next: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      next = Math.min(last, current + 1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      next = current < 0 ? 0 : Math.max(0, current - 1)
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = last
    }
    if (next === null) return
    event.preventDefault()
    setKeyboard(true)
    setHover(next)
  }

  const label = twenty
    ? `Power curve for ${rangeLabel}: ${curve.length} durations, ${twenty.watts} W for 20 minutes.`
    : `Power curve for ${rangeLabel}: ${curve.length} durations.`

  return (
    <div className="space-y-3">
      <div className="flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <ul className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className="bg-primary h-0.5 w-3" />
            {rangeLabel}
          </li>
          {allTime ? (
            <li className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="border-muted-foreground w-3 border-t-2 border-dashed"
              />
              All-time best
            </li>
          ) : null}
        </ul>
        <p className="text-muted-foreground font-mono text-xs tabular-nums">
          {hovered ? (
            <>
              {formatCurveDuration(hovered.seconds)} · {hovered.watts} W
              {hoveredAllTime ? ` · all time ${hoveredAllTime.watts} W` : ''}
            </>
          ) : null}
        </p>
      </div>
      <div ref={containerRef} className="w-full">
        {width > 0 ? (
          <svg
            role="img"
            aria-label={`${label} Use the arrow keys to read each duration.`}
            tabIndex={0}
            width={width}
            height={HEIGHT + X_AXIS}
            className="focus-visible:outline-ring block touch-pan-y rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2"
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHover(null)}
            onKeyDown={onKeyDown}
            onBlur={() => {
              setKeyboard(false)
              setHover(null)
            }}
          >
            {[0, top / 4, top / 2, (3 * top) / 4, top].map((tick) => (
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
                  {Math.round(tick)}
                </text>
              </g>
            ))}
            {ticks.map((tick) => (
              <text
                key={`x-${tick}`}
                x={xAt(tick)}
                y={HEIGHT + 14}
                textAnchor={tick === 1 ? 'start' : 'middle'}
                className={AXIS_TEXT}
              >
                {formatEffortDuration(tick)}
              </text>
            ))}
            {allTime && allTime.length > 0 ? (
              <path
                d={path(allTime)}
                className="stroke-muted-foreground fill-none"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
            ) : null}
            {curve.length > 1 ? (
              <path
                d={path(curve)}
                className="stroke-primary fill-none"
                strokeWidth={2}
              />
            ) : null}
            {curve.length === 1 && curve[0] !== twenty ? (
              // One duration draws no line: show it as a point.
              <circle
                data-testid="power-curve-single-point"
                cx={xAt(curve[0].seconds)}
                cy={yAt(curve[0].watts)}
                r={3.5}
                className="fill-primary"
              />
            ) : null}
            {twenty ? (
              <circle
                cx={xAt(twenty.seconds)}
                cy={yAt(twenty.watts)}
                r={3.5}
                className="fill-primary"
              />
            ) : null}
            {hovered ? (
              <line
                x1={xAt(hovered.seconds)}
                x2={xAt(hovered.seconds)}
                y1={0}
                y2={HEIGHT}
                className="stroke-foreground/40"
              />
            ) : null}
          </svg>
        ) : (
          <div style={{ height: HEIGHT + X_AXIS }} />
        )}
      </div>
      <p
        data-testid="power-curve-announcer"
        aria-live="polite"
        className="sr-only"
      >
        {keyboard && hovered
          ? `${formatCurveDuration(hovered.seconds)}: ${hovered.watts} W${
              hoveredAllTime ? `, all time ${hoveredAllTime.watts} W` : ''
            }`
          : ''}
      </p>
      <ul className="sr-only" aria-label={`Power curve points, ${rangeLabel}`}>
        {curve.map((point) => (
          <li key={point.seconds}>
            {formatCurveDuration(point.seconds)}: {point.watts} W
          </li>
        ))}
      </ul>
    </div>
  )
}
