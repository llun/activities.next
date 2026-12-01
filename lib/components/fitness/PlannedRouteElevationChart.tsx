import { FC } from 'react'

import { ChartTimeLabels } from '@/app/(timeline)/[actor]/[status]/FitnessAnalysisCharts'
import { buildGappedChartPaths } from '@/app/(timeline)/[actor]/[status]/fitnessChartData'
import { ANALYSIS_SERIES_COLOURS } from '@/lib/components/fitness/palette'
import type { ElevationProfilePoint } from '@/lib/fitness/plannedRoute/elevation'
import { cn } from '@/lib/utils'

const VIEW_WIDTH = 1000
const VIEW_HEIGHT = 100
const Y_PADDING_METERS = 2
const LABEL_COUNT = 5

const formatKilometres = (kilometres: number) => {
  if (kilometres === 0) return '0 km'
  return `${kilometres < 10 ? kilometres.toFixed(1) : Math.round(kilometres)} km`
}

/**
 * A planned route's elevation over distance. `profile` is already smoothed and
 * evenly spaced (`getSmoothedElevationProfile`), so it is drawn as it is.
 */
export const PlannedRouteElevationChart: FC<{
  profile: ElevationProfilePoint[]
  className?: string
}> = ({ profile, className }) => {
  if (profile.length < 2) return null

  const elevations = profile.map((point) => point.elevationMeters)
  // A loop, not a spread: a profile can outgrow Safari's 65,536 arguments.
  let min = Infinity
  let max = -Infinity
  for (const elevation of elevations) {
    if (elevation < min) min = elevation
    if (elevation > max) max = elevation
  }
  const totalKilometres = profile[profile.length - 1].distanceMeters / 1000
  const paths = buildGappedChartPaths(
    elevations,
    min - Y_PADDING_METERS,
    max + Y_PADDING_METERS,
    VIEW_WIDTH,
    VIEW_HEIGHT
  )
  const labels = Array.from({ length: LABEL_COUNT }, (_, index) =>
    formatKilometres((totalKilometres * index) / (LABEL_COUNT - 1))
  )
  const range = `${Math.round(min)} m to ${Math.round(max)} m`
  const colours = ANALYSIS_SERIES_COLOURS.elevation

  return (
    <div
      role="img"
      aria-label={`Elevation profile, from ${range} over ${formatKilometres(totalKilometres)}`}
      className={cn('flex flex-col gap-2', className)}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-xs uppercase tracking-[0.03em] text-muted-foreground">
          Elevation
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {range}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        className="h-24 w-full"
      >
        <path d={paths.area} className={colours.fill} fillOpacity={0.18} />
        <path
          d={paths.line}
          fill="none"
          className={colours.stroke}
          strokeWidth={1.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <ChartTimeLabels labels={labels} />
    </div>
  )
}
