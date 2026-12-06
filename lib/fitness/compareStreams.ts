/**
 * Pure logic of an activity's Compare recordings page: the streams payload the route-data
 * endpoint serves with `?detail=streams`, lining several recordings up on one
 * x axis, and the per-file summary the comparison table shows.
 *
 * It imports only the pure best-efforts maths (`@/lib/fitness/bestEfforts`),
 * so the route handler, the page and the tests share it without pulling
 * server or client code into each other.
 */
import { computeBestEfforts } from '@/lib/fitness/bestEfforts'
import type { FitnessLap } from '@/lib/services/fitness-files/activityData'

/** One recording's samples as parallel columns, owner-only, never trimmed. */
export interface FitnessCompareStreams {
  totalDurationSeconds: number
  /** Epoch ms of the first sample, when the file records clock time. */
  startTimestamp?: number
  /** Seconds from the first sample, pauses included. */
  elapsedSeconds: number[]
  power?: Array<number | null>
  heartRate?: Array<number | null>
  cadence?: Array<number | null>
  /** km/h, like the rest of the fitness payloads. */
  speed?: Array<number | null>
  altitude?: Array<number | null>
  distanceMeters?: Array<number | null>
  laps?: FitnessLap[]
}

export const COMPARE_METRICS = [
  'power',
  'heartRate',
  'cadence',
  'speed',
  'altitude'
] as const

export type CompareMetric = (typeof COMPARE_METRICS)[number]

export const COMPARE_METRIC_LABELS: Record<CompareMetric, string> = {
  power: 'Power',
  heartRate: 'Heart rate',
  cadence: 'Cadence',
  speed: 'Speed',
  altitude: 'Elevation'
}

export const COMPARE_METRIC_UNITS: Record<CompareMetric, string> = {
  power: 'W',
  heartRate: 'bpm',
  cadence: 'rpm',
  speed: 'km/h',
  altitude: 'm'
}

/** Metrics shown when a comparison first opens, if the files have them. */
export const DEFAULT_COMPARE_METRICS: CompareMetric[] = [
  'power',
  'heartRate',
  'cadence'
]

export const COMPARE_AXES = ['clock', 'start', 'distance', 'lap'] as const
export type CompareAxis = (typeof COMPARE_AXES)[number]

export const MAX_COMPARE_FILES = 4
/**
 * The Compare page of one activity's recordings (`<status path>/compare`),
 * the one on screen first, or null when the activity has fewer than two
 * processed recordings: Compare only ever lines up the recordings merged into
 * one activity.
 */
export const getCompareRecordingsHref = (
  statusPath: string,
  files: ReadonlyArray<{ id: string; processingStatus?: string | null }>,
  selectedId?: string
): string | null => {
  const completed = files.filter(
    (file) => file.processingStatus === 'completed'
  )
  if (completed.length < 2) return null
  const ids = [
    ...completed.filter((file) => file.id === selectedId),
    ...completed.filter((file) => file.id !== selectedId)
  ]
    .slice(0, MAX_COMPARE_FILES)
    .map((file) => encodeURIComponent(file.id))
  return `${statusPath}/compare?files=${ids.join(',')}`
}
/** The letters files are known by on the page, in the order they were added. */
export const COMPARE_FILE_LETTERS = ['A', 'B', 'C', 'D'] as const
/** The largest manual or automatic offset, in seconds, either way. */
export const MAX_COMPARE_OFFSET_SECONDS = 600
/** How far Auto-sync looks either way for the best match, in seconds. */
export const AUTO_SYNC_WINDOW_SECONDS = 120
/** A gap between samples longer than this is a pause, not a sample interval. */
export const PAUSE_GAP_SECONDS = 10
/** A run of empty bins no longer than this (axis units) is bridged. */
const BRIDGE_SECONDS = 12
const BRIDGE_METERS = 60
/** The most bins a chart row is drawn with. */
export const MAX_COMPARE_BINS = 800
/** A sample interval longer than this does not count towards time totals. */
const MAX_COUNTED_INTERVAL_SECONDS = 30

const FILE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/

/**
 * The file ids of a `?files=a,b` parameter: trimmed, de-duplicated, in order,
 * at most `MAX_COMPARE_FILES`. Anything that is not an id is dropped.
 */
export const parseCompareFileIds = (
  raw: string | string[] | undefined | null
): string[] => {
  const values = Array.isArray(raw) ? raw : raw ? [raw] : []
  const ids: string[] = []
  for (const value of values) {
    for (const part of value.split(',')) {
      const id = part.trim()
      if (!FILE_ID_PATTERN.test(id) || ids.includes(id)) continue
      ids.push(id)
      if (ids.length === MAX_COMPARE_FILES) return ids
    }
  }
  return ids
}

/** `?offset=0,4,-3`: one whole number of seconds per file, clamped. */
export const parseCompareOffsets = (
  raw: string | null | undefined,
  count: number
): number[] => {
  const parts = (raw ?? '').split(',')
  return Array.from({ length: count }, (_, index) => {
    const value = Number.parseInt(parts[index] ?? '', 10)
    if (!Number.isFinite(value)) return 0
    return clampOffset(value)
  })
}

export const clampOffset = (value: number) =>
  Math.max(
    -MAX_COMPARE_OFFSET_SECONDS,
    Math.min(MAX_COMPARE_OFFSET_SECONDS, Math.round(value))
  )

export const parseCompareAxis = (
  raw: string | null | undefined
): CompareAxis | null =>
  (COMPARE_AXES as readonly string[]).includes(raw ?? '')
    ? (raw as CompareAxis)
    : null

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

export const hasMetric = (
  streams: FitnessCompareStreams,
  metric: CompareMetric
): boolean => Boolean(streams[metric]?.some(isNumber))

export const hasDistance = (streams: FitnessCompareStreams): boolean =>
  Boolean(streams.distanceMeters?.some((value) => isNumber(value) && value > 0))

/** The clock span a recording covers, or null without clock time. */
export const getClockSpan = (
  streams: FitnessCompareStreams
): { start: number; end: number } | null => {
  if (!isNumber(streams.startTimestamp)) return null
  const last = streams.elapsedSeconds[streams.elapsedSeconds.length - 1] ?? 0
  return {
    start: streams.startTimestamp,
    end: streams.startTimestamp + Math.max(last, 0) * 1000
  }
}

/**
 * True when every file overlaps the first one in clock time: the same session
 * recorded more than once (a trainer head unit and a virtual-ride app).
 */
export const isSameSession = (files: FitnessCompareStreams[]): boolean => {
  if (files.length < 2) return false
  const spans = files.map(getClockSpan)
  const [first, ...rest] = spans
  if (!first) return false
  return rest.every(
    (span) => span !== null && span.start < first.end && first.start < span.end
  )
}

/** The axes that make sense for these files, in the order they are offered. */
export const getAvailableAxes = (
  files: FitnessCompareStreams[]
): CompareAxis[] => {
  const axes: CompareAxis[] = []
  if (isSameSession(files)) axes.push('clock')
  axes.push('start')
  if (files.length > 0 && files.every(hasDistance)) axes.push('distance')
  if (getSharedLapCount(files) >= 2) axes.push('lap')
  return axes
}

/** The number of laps every file has: the laps the lap axis can start from. */
export const getSharedLapCount = (files: FitnessCompareStreams[]): number =>
  files.length > 0
    ? Math.min(...files.map((file) => file.laps?.length ?? 0))
    : 0

/**
 * Each lap's start in the file's own sample seconds. A lap's
 * `startElapsedSeconds` counts from the session start, but samples count from
 * the first sample (a GPS file's first fix, for one), so a lap with a clock
 * time is placed by it, as the activity page's lap splits are.
 */
export const getLapStarts = (streams: FitnessCompareStreams): number[] =>
  (streams.laps ?? []).map((lap) =>
    isNumber(lap.startTimestamp) && isNumber(streams.startTimestamp)
      ? Math.max(0, (lap.startTimestamp - streams.startTimestamp) / 1000)
      : lap.startElapsedSeconds
  )

/** The epoch ms the clock axis measures every file from: the earliest start. */
export const getReferenceStart = (
  files: FitnessCompareStreams[]
): number | undefined => {
  const starts = files.map((file) => file.startTimestamp).filter(isNumber)
  return starts.length > 0 ? Math.min(...starts) : undefined
}

export const getDefaultAxis = (files: FitnessCompareStreams[]): CompareAxis =>
  isSameSession(files) ? 'clock' : 'start'

/**
 * Seconds from the start with pauses cut short: a gap longer than
 * `PAUSE_GAP_SECONDS`, or three typical intervals for a file recorded less
 * often than that, counts as one typical interval.
 */
export const toMovingSeconds = (elapsed: number[]): number[] => {
  if (elapsed.length === 0) return []
  const steps: number[] = []
  for (let index = 1; index < elapsed.length; index++) {
    const step = elapsed[index] - elapsed[index - 1]
    if (step > 0) steps.push(step)
  }
  steps.sort((a, b) => a - b)
  const typical = steps.length > 0 ? steps[Math.floor(steps.length / 2)] : 1
  const pauseGap = Math.max(PAUSE_GAP_SECONDS, typical * 3)
  const moving = [0]
  for (let index = 1; index < elapsed.length; index++) {
    const step = elapsed[index] - elapsed[index - 1]
    moving.push(
      moving[index - 1] + (step > pauseGap ? typical : Math.max(0, step))
    )
  }
  return moving
}

export interface ComparePositionOptions {
  axis: CompareAxis
  /** Seconds added to this file on a time axis. */
  offsetSeconds?: number
  /** Clock axis: the epoch ms every file is measured from. */
  referenceStart?: number
  /** Lap axis: the lap (0-based) whose start becomes 0. */
  lapIndex?: number
}

/**
 * Where each sample sits on the shared x axis (seconds, or metres for
 * `distance`); null for a sample with no place on it.
 */
export const getSamplePositions = (
  streams: FitnessCompareStreams,
  options: ComparePositionOptions
): Array<number | null> => {
  const offset = options.offsetSeconds ?? 0
  const elapsed = streams.elapsedSeconds
  switch (options.axis) {
    case 'distance':
      return elapsed.map((_, index) => {
        const value = streams.distanceMeters?.[index]
        return isNumber(value) ? value : null
      })
    case 'clock': {
      const base =
        isNumber(streams.startTimestamp) && isNumber(options.referenceStart)
          ? (streams.startTimestamp - options.referenceStart) / 1000
          : 0
      return elapsed.map((seconds) => base + seconds + offset)
    }
    case 'lap': {
      const lapStart = getLapStarts(streams)[options.lapIndex ?? 0] ?? 0
      return elapsed.map((seconds) => seconds - lapStart + offset)
    }
    case 'start':
    default:
      return toMovingSeconds(elapsed).map((seconds) => seconds + offset)
  }
}

export interface CompareRowSeries {
  /** One value per bin, null where the file has nothing. */
  values: Array<number | null>
}

export interface CompareTimeline {
  axis: CompareAxis
  /** The first bin's left edge and the last bin's right edge, axis units. */
  domain: [number, number]
  binCount: number
  /** `series[metric][fileIndex]`. */
  series: Record<CompareMetric, CompareRowSeries[]>
}

const bridgeGaps = (
  values: Array<number | null>,
  maxBins: number
): Array<number | null> => {
  const out = [...values]
  let index = 0
  while (index < out.length) {
    if (out[index] !== null) {
      index++
      continue
    }
    let end = index
    while (end < out.length && out[end] === null) end++
    const before = index - 1
    const after = end
    if (
      before >= 0 &&
      after < out.length &&
      end - index <= maxBins &&
      out[before] !== null &&
      out[after] !== null
    ) {
      const from = out[before] as number
      const to = out[after] as number
      for (let fill = index; fill < end; fill++) {
        const share = (fill - before) / (after - before)
        out[fill] = from + (to - from) * share
      }
    }
    index = end
  }
  return out
}

/**
 * Lines every file up on one axis and bins each metric, so the rows of the
 * chart share one x scale. A shorter file simply ends; a missing metric is a
 * row of nulls; empty stretches no longer than a few seconds (sample spacing)
 * are bridged, longer ones (a sensor dropout, a pause) stay gaps.
 */
export const buildCompareTimeline = (
  files: FitnessCompareStreams[],
  options: {
    axis: CompareAxis
    offsets?: number[]
    lapIndex?: number
    maxBins?: number
  }
): CompareTimeline => {
  const referenceStart = getReferenceStart(files)
  const positions = files.map((file, index) =>
    getSamplePositions(file, {
      axis: options.axis,
      offsetSeconds:
        options.axis === 'distance' ? 0 : (options.offsets?.[index] ?? 0),
      referenceStart,
      lapIndex: options.lapIndex
    })
  )

  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const list of positions) {
    for (const value of list) {
      if (value === null) continue
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  const empty = (): Record<CompareMetric, CompareRowSeries[]> =>
    Object.fromEntries(
      COMPARE_METRICS.map((metric) => [
        metric,
        files.map(() => ({ values: [] as Array<number | null> }))
      ])
    ) as unknown as Record<CompareMetric, CompareRowSeries[]>

  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    return {
      axis: options.axis,
      domain: [0, 0],
      binCount: 0,
      series: empty()
    }
  }

  const span = max - min
  const unitsPerSecondBin = options.axis === 'distance' ? 5 : 1
  const binCount = Math.max(
    2,
    Math.min(
      options.maxBins ?? MAX_COMPARE_BINS,
      Math.ceil(span / unitsPerSecondBin)
    )
  )
  const binWidth = span / binCount
  // Only empty bins that together span no more than the bridge length are
  // joined; when one bin is already wider, an empty bin is a real gap.
  const bridgeBins = Math.floor(
    (options.axis === 'distance' ? BRIDGE_METERS : BRIDGE_SECONDS) / binWidth
  )

  const series = empty()
  files.forEach((file, fileIndex) => {
    for (const metric of COMPARE_METRICS) {
      const source = file[metric]
      if (!source || !source.some(isNumber)) {
        series[metric][fileIndex] = {
          values: Array.from({ length: binCount }, () => null)
        }
        continue
      }
      const sums = new Float64Array(binCount)
      const counts = new Uint32Array(binCount)
      positions[fileIndex].forEach((position, sampleIndex) => {
        const value = source[sampleIndex]
        if (position === null || !isNumber(value)) return
        // A recorded 0 bpm is a dropped strap, not a heart rate.
        if (metric === 'heartRate' && value <= 0) return
        const bin = Math.min(
          binCount - 1,
          Math.max(0, Math.floor((position - min) / binWidth))
        )
        sums[bin] += value
        counts[bin] += 1
      })
      const values = Array.from({ length: binCount }, (_, bin) =>
        counts[bin] > 0 ? sums[bin] / counts[bin] : null
      )
      series[metric][fileIndex] = { values: bridgeGaps(values, bridgeBins) }
    }
  })

  return {
    axis: options.axis,
    domain: [min, max],
    binCount,
    series
  }
}

/**
 * Each sample held until the next one, as one value per whole second from the
 * first sample (pauses longer than `MAX_COUNTED_INTERVAL_SECONDS` left empty).
 */
export const toPerSecond = (
  streams: FitnessCompareStreams,
  metric: CompareMetric
): Array<number | null> => {
  const source = streams[metric]
  const elapsed = streams.elapsedSeconds
  if (!source || elapsed.length === 0) return []
  const length = Math.max(0, Math.ceil(elapsed[elapsed.length - 1] ?? 0)) + 1
  const out: Array<number | null> = Array.from({ length }, () => null)
  for (let index = 0; index < elapsed.length; index++) {
    const value = source[index]
    if (!isNumber(value)) continue
    const from = Math.max(0, Math.round(elapsed[index]))
    const next = elapsed[index + 1]
    // Held up to where the next sample starts, so samples a fraction over a
    // second apart leave no empty seconds between them.
    const hold =
      isNumber(next) && next - elapsed[index] <= MAX_COUNTED_INTERVAL_SECONDS
        ? Math.max(1, Math.round(next) - from)
        : 1
    for (let second = from; second < Math.min(length, from + hold); second++) {
      out[second] = value
    }
  }
  return out
}

const pearson = (a: number[], b: number[]): number => {
  const n = a.length
  if (n < 30) return Number.NEGATIVE_INFINITY
  let sumA = 0
  let sumB = 0
  for (let index = 0; index < n; index++) {
    sumA += a[index]
    sumB += b[index]
  }
  const meanA = sumA / n
  const meanB = sumB / n
  let cov = 0
  let varA = 0
  let varB = 0
  for (let index = 0; index < n; index++) {
    const da = a[index] - meanA
    const db = b[index] - meanB
    cov += da * db
    varA += da * da
    varB += db * db
  }
  if (varA === 0 || varB === 0) return Number.NEGATIVE_INFINITY
  return cov / Math.sqrt(varA * varB)
}

/**
 * A metric as one value per whole second of its axis position, each sample
 * held until the next (a jump longer than `MAX_COUNTED_INTERVAL_SECONDS` left
 * empty). `origin` is the position of `values[0]`.
 */
const toPositionedSeconds = (
  streams: FitnessCompareStreams,
  metric: CompareMetric,
  positions: Array<number | null>
): { origin: number; values: Array<number | null> } => {
  const source = streams[metric]
  const placed = positions.filter(isNumber)
  if (!source || placed.length === 0) return { origin: 0, values: [] }
  const origin = Math.floor(Math.min(...placed))
  const length = Math.ceil(Math.max(...placed)) - origin + 1
  const values: Array<number | null> = Array.from({ length }, () => null)
  positions.forEach((position, index) => {
    const value = source[index]
    if (!isNumber(position) || !isNumber(value)) return
    const next = positions[index + 1]
    const step = isNumber(next) ? next - position : 0
    const hold =
      step > 0 && step <= MAX_COUNTED_INTERVAL_SECONDS
        ? Math.max(1, Math.round(position + step) - Math.round(position))
        : 1
    const from = Math.round(position) - origin
    for (let second = from; second < Math.min(length, from + hold); second++) {
      values[second] = value
    }
  })
  return { origin, values }
}

/**
 * The offset (seconds, to add to `other`) that best lines its power up with
 * the baseline's, or its heart rate when either has no power: the shift within
 * `AUTO_SYNC_WINDOW_SECONDS` of where the axis already puts it with the
 * highest correlation. The search runs on the axis's own positions (clock
 * time, moving time with pauses cut short, or time from the chosen lap), so
 * the offset it finds is the one the chart needs. Null when there is not
 * enough shared signal, or on the distance axis, which has no offset.
 */
export const estimateSyncOffset = (
  baseline: FitnessCompareStreams,
  other: FitnessCompareStreams,
  options: Omit<ComparePositionOptions, 'offsetSeconds'>
): number | null => {
  if (options.axis === 'distance') return null
  const metric: CompareMetric | null =
    hasMetric(baseline, 'power') && hasMetric(other, 'power')
      ? 'power'
      : hasMetric(baseline, 'heartRate') && hasMetric(other, 'heartRate')
        ? 'heartRate'
        : null
  if (!metric) return null
  const a = toPositionedSeconds(
    baseline,
    metric,
    getSamplePositions(baseline, options)
  )
  const b = toPositionedSeconds(
    other,
    metric,
    getSamplePositions(other, options)
  )

  let bestOffset: number | null = null
  let bestScore = Number.NEGATIVE_INFINITY
  // Every whole second across the window: a coarser first pass can land on a
  // repeating interval's twin instead of the real match.
  for (
    let offset = -AUTO_SYNC_WINDOW_SECONDS;
    offset <= AUTO_SYNC_WINDOW_SECONDS;
    offset++
  ) {
    // Other's position `p` is drawn at `p + offset`, beside the baseline's.
    const xs: number[] = []
    const ys: number[] = []
    for (let j = 0; j < b.values.length; j++) {
      const i = b.origin + j + offset - a.origin
      if (i < 0 || i >= a.values.length) continue
      const va = a.values[i]
      const vb = b.values[j]
      if (va === null || vb === null) continue
      xs.push(va)
      ys.push(vb)
    }
    const score = pearson(xs, ys)
    if (score > bestScore) {
      bestScore = score
      bestOffset = offset
    }
  }
  return bestScore > 0.3 ? bestOffset : null
}

export interface CompareSummary {
  durationSeconds: number
  distanceMeters: number | null
  avgPower: number | null
  normalizedPower: number | null
  maxPower: number | null
  workKj: number | null
  avgHeartRate: number | null
  maxHeartRate: number | null
  /** Seconds the heart rate strap sent nothing while the file was recording. */
  heartRateGapSeconds: number | null
  avgCadence: number | null
  avgSpeed: number | null
}

const timeWeighted = (
  streams: FitnessCompareStreams,
  metric: CompareMetric,
  { skipZero }: { skipZero: boolean }
): { avg: number | null; max: number | null; total: number } => {
  const source = streams[metric]
  const elapsed = streams.elapsedSeconds
  if (!source) return { avg: null, max: null, total: 0 }
  let weighted = 0
  let seconds = 0
  let max: number | null = null
  for (let index = 0; index < elapsed.length; index++) {
    const value = source[index]
    if (!isNumber(value) || (skipZero && value <= 0)) continue
    if (max === null || value > max) max = value
    const next = elapsed[index + 1]
    const dt = isNumber(next) ? next - elapsed[index] : 1
    if (dt <= 0 || dt > MAX_COUNTED_INTERVAL_SECONDS) continue
    weighted += value * dt
    seconds += dt
  }
  return {
    avg: seconds > 0 ? weighted / seconds : max,
    max,
    total: weighted
  }
}

/** Coggan normalized power: 30 s rolling mean, fourth-power mean, fourth root. */
export const getNormalizedPower = (
  streams: FitnessCompareStreams
): number | null => {
  const perSecond = toPerSecond(streams, 'power')
  if (perSecond.length < 30) return null
  const window: number[] = []
  let sum = 0
  let fourth = 0
  let count = 0
  for (const value of perSecond) {
    if (value === null) continue
    window.push(value)
    sum += value
    if (window.length > 30) sum -= window.shift() as number
    if (window.length === 30) {
      fourth += (sum / 30) ** 4
      count++
    }
  }
  return count > 0 ? (fourth / count) ** 0.25 : null
}

export const getHeartRateGapSeconds = (
  streams: FitnessCompareStreams
): number | null => {
  const heartRate = streams.heartRate
  if (!heartRate || !heartRate.some((value) => isNumber(value) && value > 0)) {
    return null
  }
  const elapsed = streams.elapsedSeconds
  let gap = 0
  // Each interval counts against the sample that starts it.
  for (let index = 0; index < elapsed.length - 1; index++) {
    const dt = elapsed[index + 1] - elapsed[index]
    if (dt <= 0 || dt > MAX_COUNTED_INTERVAL_SECONDS) continue
    const value = heartRate[index]
    if (!isNumber(value) || value <= 0) gap += dt
  }
  return Math.round(gap)
}

export const summariseStreams = (
  streams: FitnessCompareStreams
): CompareSummary => {
  const power = timeWeighted(streams, 'power', { skipZero: false })
  const heartRate = timeWeighted(streams, 'heartRate', { skipZero: true })
  const cadence = timeWeighted(streams, 'cadence', { skipZero: true })
  const speed = timeWeighted(streams, 'speed', { skipZero: false })
  const distances = (streams.distanceMeters ?? []).filter(isNumber)
  return {
    durationSeconds: streams.totalDurationSeconds,
    distanceMeters: distances.length > 0 ? Math.max(...distances) : null,
    avgPower: power.avg,
    normalizedPower: getNormalizedPower(streams),
    maxPower: power.max,
    workKj: power.avg !== null ? power.total / 1000 : null,
    avgHeartRate: heartRate.avg,
    maxHeartRate: heartRate.max,
    heartRateGapSeconds: getHeartRateGapSeconds(streams),
    avgCadence: cadence.avg,
    avgSpeed: speed.avg
  }
}

/** Per-second values for zone tallies (heart rate without dropouts). */
export const getPerSecondValues = (
  streams: FitnessCompareStreams,
  metric: CompareMetric
): number[] =>
  toPerSecond(streams, metric).filter(
    (value): value is number =>
      value !== null && (metric !== 'heartRate' || value > 0)
  )

/** The durations the Compare page's power curve shows, in seconds. */
export const COMPARE_POWER_CURVE_DURATIONS = [5, 15, 60, 300, 1200, 3600]

/**
 * Best average power (W) for each duration the file is long enough for,
 * from its own streams, so every recording of a post gets a curve (stored
 * best efforts exist only for a post's primary file).
 */
export const getBestPower = (
  streams: FitnessCompareStreams,
  durations: number[] = COMPARE_POWER_CURVE_DURATIONS
): Record<number, number> => {
  const perSecond = toPerSecond(streams, 'power')
  if (!perSecond.some((value) => value !== null)) return {}
  // Pauses count as 0 W, as on the activity page's power curve.
  return Object.fromEntries(
    computeBestEfforts(
      perSecond.map((value) => value ?? 0),
      1,
      durations
    ).map((effort) => [effort.durationSeconds, effort.watts])
  )
}

/**
 * A lap's average power and heart rate: the file's own figures when it has
 * them, else the mean of the samples inside the lap.
 */
export const getLapAverages = (
  streams: FitnessCompareStreams,
  lapIndex: number
): { avgPower: number | null; avgHeartRate: number | null } | null => {
  const lap = streams.laps?.[lapIndex]
  if (!lap) return null
  // A lap runs to the next lap's start (a TCX lap's own duration leaves out
  // paused time), the way the activity page's lap splits are cut.
  const starts = getLapStarts(streams)
  const from = starts[lapIndex]
  const next = starts[lapIndex + 1]
  const to = isNumber(next) && next > from ? next : from + lap.durationSeconds
  const mean = (metric: CompareMetric) => {
    const source = streams[metric]
    if (!source) return null
    let sum = 0
    let count = 0
    streams.elapsedSeconds.forEach((seconds, index) => {
      const value = source[index]
      if (seconds < from || seconds >= to || !isNumber(value)) return
      if (metric === 'heartRate' && value <= 0) return
      sum += value
      count++
    })
    return count > 0 ? sum / count : null
  }
  return {
    avgPower: isNumber(lap.avgPower) ? lap.avgPower : mean('power'),
    avgHeartRate: isNumber(lap.avgHeartRate)
      ? lap.avgHeartRate
      : mean('heartRate')
  }
}
