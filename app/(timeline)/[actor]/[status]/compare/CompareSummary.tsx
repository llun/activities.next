'use client'

import { HeartPulse, ListOrdered, Table2, Zap } from 'lucide-react'
import { type FC, type ReactNode, useMemo } from 'react'

import {
  type HeartRateZone,
  computeHeartRateZones,
  computeZoneTimes
} from '@/app/(timeline)/[actor]/[status]/fitnessChartData'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
import {
  TABLE_CELL_CLASS,
  TABLE_HEAD_ROW_CLASS,
  TableFrame
} from '@/lib/components/surface/TableFrame'
import {
  COMPARE_POWER_CURVE_DURATIONS,
  type CompareSummary,
  type FitnessCompareStreams,
  getBestPower,
  getLapAverages,
  getPerSecondValues
} from '@/lib/fitness/compareStreams'
import {
  DEFAULT_HEART_RATE_ZONES,
  type TrainingZoneSettings,
  getHeartRateZones,
  getPowerZones
} from '@/lib/fitness/trainingZones'
import { cn } from '@/lib/utils'
import { formatFitnessDistance } from '@/lib/utils/fitness'

import type { CompareChartFile } from './CompareStreamsChart'
import { formatSignedDuration, formatSignedNumber } from './compareFormat'

export const FileTile: FC<{ file: CompareChartFile; className?: string }> = ({
  file,
  className
}) => (
  <span
    className={cn(
      'inline-flex size-5 shrink-0 items-center justify-center rounded-sm font-mono text-[11px] font-bold',
      file.colour.bg,
      file.colour.letter,
      className
    )}
    aria-hidden="true"
  >
    {file.letter}
  </span>
)

interface StatRow {
  label: string
  get: (summary: CompareSummary) => number | null
  format: (value: number) => string
  formatDelta: (value: number) => string
}

const round = (unit: string) => (value: number) =>
  `${Math.round(value)} ${unit}`
const delta =
  (unit: string, digits = 0) =>
  (value: number) =>
    `${formatSignedNumber(value, digits)} ${unit}`

const STAT_ROWS: StatRow[] = [
  {
    label: 'Duration',
    get: (summary) => summary.durationSeconds,
    format: formatSignedDuration,
    formatDelta: (value) =>
      value > 0
        ? `+${formatSignedDuration(value)}`
        : formatSignedDuration(value)
  },
  {
    label: 'Distance',
    get: (summary) => summary.distanceMeters,
    format: (value) =>
      formatFitnessDistance(value, { fallback: '0.00 km' }) ?? '',
    formatDelta: (value) => `${formatSignedNumber(value / 1000, 2)} km`
  },
  {
    label: 'Avg power',
    get: (summary) => summary.avgPower,
    format: round('W'),
    formatDelta: delta('W')
  },
  {
    label: 'Normalized power',
    get: (summary) => summary.normalizedPower,
    format: round('W'),
    formatDelta: delta('W')
  },
  {
    label: 'Max power',
    get: (summary) => summary.maxPower,
    format: round('W'),
    formatDelta: delta('W')
  },
  {
    label: 'Work',
    get: (summary) => summary.workKj,
    format: round('kJ'),
    formatDelta: delta('kJ')
  },
  {
    label: 'Avg heart rate',
    get: (summary) => summary.avgHeartRate,
    format: round('bpm'),
    formatDelta: delta('bpm')
  },
  {
    label: 'Max heart rate',
    get: (summary) => summary.maxHeartRate,
    format: round('bpm'),
    formatDelta: delta('bpm')
  },
  {
    label: 'Heart rate gaps',
    get: (summary) => summary.heartRateGapSeconds,
    format: formatSignedDuration,
    formatDelta: (value) =>
      value > 0
        ? `+${formatSignedDuration(value)}`
        : formatSignedDuration(value)
  },
  {
    label: 'Avg cadence',
    get: (summary) => summary.avgCadence,
    format: round('rpm'),
    formatDelta: delta('rpm')
  },
  {
    label: 'Avg speed',
    get: (summary) => summary.avgSpeed,
    format: (value) => `${value.toFixed(1)} km/h`,
    formatDelta: delta('km/h', 1)
  }
]

const HeaderCells: FC<{ files: CompareChartFile[]; first: string }> = ({
  files,
  first
}) => (
  <tr className={TABLE_HEAD_ROW_CLASS}>
    <th scope="col" className={cn(TABLE_CELL_CLASS, 'font-medium')}>
      {first}
    </th>
    {files.map((file) => (
      <th
        key={file.letter}
        scope="col"
        className={cn(TABLE_CELL_CLASS, 'text-right font-medium')}
      >
        <span className="inline-flex items-center gap-1.5">
          <FileTile file={file} />
          <span className="sr-only">File {file.letter}</span>
        </span>
      </th>
    ))}
  </tr>
)

/** Each file's numbers beside the baseline's, with the difference under them. */
export const CompareStatsTable: FC<{
  files: CompareChartFile[]
  summaries: CompareSummary[]
  baselineIndex: number
}> = ({ files, summaries, baselineIndex }) => {
  const rows = STAT_ROWS.filter((row) =>
    summaries.some((summary) => row.get(summary) !== null)
  )
  const base = summaries[baselineIndex]
  return (
    <TableFrame aria-label="Comparison summary">
      <thead>
        <HeaderCells files={files} first="Stat" />
      </thead>
      <tbody>
        {rows.map((row) => {
          const baseValue = base ? row.get(base) : null
          return (
            <tr key={row.label} className="border-b last:border-b-0">
              <th
                scope="row"
                className={cn(TABLE_CELL_CLASS, 'text-left font-normal')}
              >
                {row.label}
              </th>
              {summaries.map((summary, index) => {
                const value = row.get(summary)
                const difference =
                  index !== baselineIndex &&
                  value !== null &&
                  baseValue !== null
                    ? value - baseValue
                    : null
                return (
                  <td
                    key={files[index].letter}
                    className={cn(
                      TABLE_CELL_CLASS,
                      'text-right font-mono whitespace-nowrap tabular-nums'
                    )}
                  >
                    {value === null ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      row.format(value)
                    )}
                    {difference !== null ? (
                      <span className="block text-xs text-muted-foreground">
                        {row.formatDelta(difference)}
                      </span>
                    ) : null}
                  </td>
                )
              })}
            </tr>
          )
        })}
      </tbody>
    </TableFrame>
  )
}

// Seven columns (the file and six durations) fit a 390px phone, the 1h one
// included, only with the tighter side padding.
const CURVE_CELL_CLASS = 'px-2 sm:px-3'

const DURATION_LABELS: Record<number, string> = {
  5: '5s',
  15: '15s',
  60: '1m',
  300: '5m',
  1200: '20m',
  3600: '1h'
}

const CURVE_WIDTH = 1000
const CURVE_HEIGHT = 100

/** Best power by duration for every file, on a log time axis. */
export const ComparePowerCurve: FC<{
  files: CompareChartFile[]
  streams: FitnessCompareStreams[]
}> = ({ files, streams }) => {
  const curves = useMemo(
    () => streams.map((item) => getBestPower(item)),
    [streams]
  )
  const values = curves.flatMap((curve) => Object.values(curve))
  if (values.length === 0) return null
  const min = Math.max(0, Math.min(...values) * 0.85)
  // A flat curve (all 0 W, say) still needs a range to draw in.
  const max = Math.max(Math.max(...values) * 1.05, min + 1)
  const first = COMPARE_POWER_CURVE_DURATIONS[0]
  const last =
    COMPARE_POWER_CURVE_DURATIONS[COMPARE_POWER_CURVE_DURATIONS.length - 1]
  const x = (seconds: number) =>
    (Math.log(seconds / first) / Math.log(last / first)) * CURVE_WIDTH
  const y = (watts: number) =>
    6 + (1 - (watts - min) / (max - min)) * (CURVE_HEIGHT - 12)
  return (
    <Section title="Power curve" icon={Zap} meta="best average power">
      <Frame className="space-y-3 p-4">
        <div className="relative h-36">
          <svg
            viewBox={`0 0 ${CURVE_WIDTH} ${CURVE_HEIGHT}`}
            preserveAspectRatio="none"
            className="absolute inset-0 size-full overflow-visible"
            aria-hidden="true"
          >
            {[0.25, 0.5, 0.75].map((share) => (
              <line
                key={share}
                x1={0}
                x2={CURVE_WIDTH}
                y1={CURVE_HEIGHT * share}
                y2={CURVE_HEIGHT * share}
                className="stroke-border"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {curves.map((curve, index) => {
              const points = COMPARE_POWER_CURVE_DURATIONS.filter(
                (seconds) => typeof curve[seconds] === 'number'
              )
              if (points.length < 2) return null
              const d = points
                .map(
                  (seconds, pointIndex) =>
                    `${pointIndex ? 'L' : 'M'}${x(seconds).toFixed(1)},${y(curve[seconds]).toFixed(1)}`
                )
                .join('')
              return (
                <path
                  key={files[index].letter}
                  d={d}
                  fill="none"
                  className={files[index].colour.stroke}
                  strokeWidth={1.8}
                  vectorEffect="non-scaling-stroke"
                />
              )
            })}
          </svg>
        </div>
        <TableFrame aria-label="Best power by duration">
          <thead>
            <tr className={TABLE_HEAD_ROW_CLASS}>
              <th scope="col" className={cn(TABLE_CELL_CLASS, 'font-medium')}>
                <span className="sr-only">File</span>
              </th>
              {COMPARE_POWER_CURVE_DURATIONS.map((seconds) => (
                <th
                  key={seconds}
                  scope="col"
                  className={cn(
                    TABLE_CELL_CLASS,
                    CURVE_CELL_CLASS,
                    'text-right font-medium'
                  )}
                >
                  {DURATION_LABELS[seconds]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {curves.map((curve, index) => (
              <tr
                key={files[index].letter}
                className="border-b last:border-b-0"
              >
                <th scope="row" className={TABLE_CELL_CLASS}>
                  <FileTile file={files[index]} />
                  <span className="sr-only">File {files[index].letter}</span>
                </th>
                {COMPARE_POWER_CURVE_DURATIONS.map((seconds) => (
                  <td
                    key={seconds}
                    className={cn(
                      TABLE_CELL_CLASS,
                      CURVE_CELL_CLASS,
                      'text-right font-mono tabular-nums'
                    )}
                  >
                    {typeof curve[seconds] === 'number' ? (
                      Math.round(curve[seconds])
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </TableFrame>
      </Frame>
    </Section>
  )
}

const ZoneBars: FC<{
  files: CompareChartFile[]
  zonesByFile: Array<HeartRateZone[] | null>
}> = ({ files, zonesByFile }) => {
  const zoneList = zonesByFile.find(Boolean) ?? []
  return (
    <Frame className="space-y-2 p-4">
      {zonesByFile.map((zones, index) =>
        zones ? (
          <div key={files[index].letter} className="flex items-center gap-2">
            <FileTile file={files[index]} />
            <span className="sr-only">File {files[index].letter}</span>
            <div className="flex h-3 min-w-0 flex-1 overflow-hidden bg-muted">
              {zones.map((zone) => (
                <div
                  key={zone.name}
                  style={{
                    width: `${zone.rawPct}%`,
                    backgroundColor: zone.color
                  }}
                  title={`${zone.name} ${zone.pct}%`}
                />
              ))}
            </div>
          </div>
        ) : null
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 pt-2 font-mono text-xs tabular-nums">
        {zoneList.map((zone, zoneIndex) => (
          <div key={zone.name} className="contents">
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <span
                className="inline-block size-2"
                style={{ backgroundColor: zone.color }}
                aria-hidden="true"
              />
              {zone.name} {zone.label}
            </dt>
            <dd className="text-right">
              {zonesByFile
                .map((zones, index) =>
                  zones
                    ? `${files[index].letter} ${formatSignedDuration(zones[zoneIndex]?.seconds ?? 0)}`
                    : null
                )
                .filter(Boolean)
                .join(' · ')}
            </dd>
          </div>
        ))}
      </dl>
    </Frame>
  )
}

/** Time in each heart rate (and, with an FTP, power) zone, a bar per file. */
export const CompareZones: FC<{
  files: CompareChartFile[]
  streams: FitnessCompareStreams[]
  trainingZones: TrainingZoneSettings | null
}> = ({ files, streams, trainingZones }) => {
  const heartRateZones = useMemo(
    () =>
      getHeartRateZones({
        maxHeartRate: trainingZones?.maxHeartRate,
        restingHeartRate: trainingZones?.restingHeartRate
      }) ?? DEFAULT_HEART_RATE_ZONES,
    [trainingZones]
  )
  const powerZones = useMemo(
    () =>
      getPowerZones({
        functionalThresholdPower: trainingZones?.functionalThresholdPower
      }),
    [trainingZones]
  )
  const heartRate = useMemo(
    () =>
      streams.map((item) => {
        const values = getPerSecondValues(item, 'heartRate')
        return values.length > 0
          ? computeHeartRateZones(values, values.length, heartRateZones)
          : null
      }),
    [streams, heartRateZones]
  )
  const power = useMemo(
    () =>
      powerZones
        ? streams.map((item) => {
            const values = getPerSecondValues(item, 'power')
            return values.length > 0
              ? computeZoneTimes(values, values.length, powerZones)
              : null
          })
        : [],
    [streams, powerZones]
  )
  const sections: ReactNode[] = []
  if (heartRate.some(Boolean)) {
    sections.push(
      <Section
        key="heart-rate"
        title="Heart rate zones"
        icon={HeartPulse}
        meta={trainingZones?.maxHeartRate ? 'your zones' : 'default zones'}
      >
        <ZoneBars files={files} zonesByFile={heartRate} />
      </Section>
    )
  }
  if (power.some(Boolean)) {
    sections.push(
      <Section key="power" title="Power zones" icon={Zap} meta="from your FTP">
        <ZoneBars files={files} zonesByFile={power} />
      </Section>
    )
  }
  return sections.length > 0 ? <>{sections}</> : null
}

const formatLapCell = (streams: FitnessCompareStreams, lapIndex: number) => {
  const lap = streams.laps?.[lapIndex]
  const averages = getLapAverages(streams, lapIndex)
  if (!lap || !averages) {
    return <span className="text-muted-foreground">—</span>
  }
  const { avgPower, avgHeartRate } = averages
  // Stacked on a phone, where two or three files share the width; one line
  // per lap from `sm`, so a long ride's laps do not run to thousands of pixels.
  return (
    <span className="flex flex-col items-end sm:flex-row sm:items-baseline sm:justify-end sm:gap-3">
      <span>{avgPower !== null ? `${Math.round(avgPower)} W` : '—'}</span>
      <span>
        {avgHeartRate !== null ? `${Math.round(avgHeartRate)} bpm` : '—'}
      </span>
      <span className="text-xs text-muted-foreground">
        {formatSignedDuration(lap.durationSeconds)}
      </span>
    </span>
  )
}

/** Laps side by side, matched by lap number. */
export const CompareLaps: FC<{
  files: CompareChartFile[]
  streams: FitnessCompareStreams[]
}> = ({ files, streams }) => {
  const count = Math.max(0, ...streams.map((item) => item.laps?.length ?? 0))
  if (count < 2) return null
  return (
    <Section title="Laps" icon={ListOrdered} meta="matched by lap number">
      <TableFrame aria-label="Laps by file">
        <thead>
          <HeaderCells files={files} first="Lap" />
        </thead>
        <tbody>
          {Array.from({ length: count }, (_, lapIndex) => (
            <tr key={lapIndex} className="border-b last:border-b-0">
              <th
                scope="row"
                className={cn(
                  TABLE_CELL_CLASS,
                  'text-left align-top font-mono font-normal'
                )}
              >
                {lapIndex + 1}
              </th>
              {streams.map((item, index) => (
                <td
                  key={files[index].letter}
                  className={cn(
                    TABLE_CELL_CLASS,
                    'text-right align-top font-mono whitespace-nowrap tabular-nums'
                  )}
                >
                  {formatLapCell(item, lapIndex)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </TableFrame>
    </Section>
  )
}

export const SummaryIcon = Table2
