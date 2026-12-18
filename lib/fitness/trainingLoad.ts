/**
 * Training load: how hard each activity was, and the fitness, fatigue and form
 * the loads add up to over weeks.
 *
 * Pure like `bestEfforts.ts`. The processor stores only
 * what does not depend on the athlete's thresholds (normalized power, seconds
 * of power, and seconds spent at each heart rate), and a load is worked out
 * when it is read, from the thresholds in effect on the activity's date. So
 * changing an FTP or a max heart rate never needs every past file re-read, and
 * a dated history of thresholds moves only the activities it covers.
 *
 * - Power load is TSS: `seconds × (NP / FTP)² / 36`, so one hour at FTP is 100.
 * - Heart-rate load, for an activity without power, without an FTP or not a
 *   ride (FTP is a cycling threshold), is
 *   Banister's TRIMP scaled so that one hour at the threshold heart-rate
 *   reserve (`HEART_RATE_THRESHOLD_RESERVE`) is also 100, which puts the two on
 *   one scale for the fitness chart.
 */
import { getGearKindForActivityType } from '@/lib/services/fitness-files/sportTypes'

/** Rolling window of normalized power, in seconds. */
export const NORMALIZED_POWER_WINDOW_SECONDS = 30

/**
 * The share of heart-rate reserve taken as the threshold (the bottom of the
 * Karvonen Z5 in `trainingZones.ts` is 0.9, of Z4 0.8): an hour here scores 100.
 */
export const HEART_RATE_THRESHOLD_RESERVE = 0.85

/** Resting heart rate assumed when the athlete has set only a max. */
export const DEFAULT_RESTING_HEART_RATE = 60

/** Time constants of the fitness (chronic) and fatigue (acute) averages. */
export const FITNESS_TIME_CONSTANT_DAYS = 42
export const FATIGUE_TIME_CONSTANT_DAYS = 7

/** Seconds spent at each whole bpm, as `[bpm, seconds]`, bpm ascending. */
export type HeartRateHistogram = Array<[number, number]>

export interface TrainingLoadInputs {
  /** Seconds the power series covers, or null without power. */
  powerSeconds: number | null
  /** Normalized power in watts, or null without enough power data. */
  normalizedPower: number | null
  /** Seconds the heart-rate series covers (non-zero readings only). */
  heartRateSeconds: number | null
  heartRateHistogram: HeartRateHistogram | null
}

export interface TrainingThresholds {
  functionalThresholdPower: number | null
  maxHeartRate: number | null
  restingHeartRate: number | null
}

export interface DatedTrainingThresholds extends TrainingThresholds {
  /** When these thresholds started to apply (epoch ms). */
  effectiveFrom: number
}

/**
 * Where a dated entry came from: the zones form when it saved, or the athlete
 * by hand (a past value added or edited in Zones → History).
 */
export type TrainingThresholdsSource = 'settings' | 'manual'

/** One dated entry, as Zones → History lists it. */
export interface TrainingThresholdsEntry extends DatedTrainingThresholds {
  id: string
  source: TrainingThresholdsSource
}

export type TrainingLoadSource = 'power' | 'heart_rate'

export interface TrainingLoad {
  load: number
  source: TrainingLoadSource
  /** NP / FTP, for a power load. */
  intensityFactor: number | null
}

const roundTo = (value: number, places: number) => {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

/**
 * Normalized power: the fourth root of the mean of the fourth powers of the
 * 30-second rolling average. `sampleSeconds` is the seconds between two
 * values (see `estimateSampleSeconds`). A series shorter than one window has
 * no normalized power: the rolling average never fills.
 */
export const computeNormalizedPower = (
  power: ReadonlyArray<number>,
  sampleSeconds: number
): number | null => {
  const step = sampleSeconds > 0 ? sampleSeconds : 1
  const window = Math.max(1, Math.round(NORMALIZED_POWER_WINDOW_SECONDS / step))
  if (power.length < window) return null

  let windowSum = 0
  let sumOfFourths = 0
  let count = 0
  for (let index = 0; index < power.length; index += 1) {
    const value = Number.isFinite(power[index]) ? Math.max(0, power[index]) : 0
    windowSum += value
    if (index >= window) {
      const dropped = power[index - window]
      windowSum -= Number.isFinite(dropped) ? Math.max(0, dropped) : 0
    }
    if (index >= window - 1) {
      const average = windowSum / window
      sumOfFourths += average ** 4
      count += 1
    }
  }
  if (count === 0) return null
  return roundTo((sumOfFourths / count) ** 0.25, 1)
}

/**
 * Seconds spent at each whole bpm. Zero and non-finite readings are sensor
 * dropouts and are left out, as `avgHeartRate` leaves them out.
 */
export const computeHeartRateHistogram = (
  heartRate: ReadonlyArray<number>,
  sampleSeconds: number
): HeartRateHistogram | null => {
  const step = sampleSeconds > 0 ? sampleSeconds : 1
  const seconds = new Map<number, number>()
  for (const value of heartRate) {
    if (!Number.isFinite(value) || value <= 0) continue
    const bpm = Math.round(value)
    seconds.set(bpm, (seconds.get(bpm) ?? 0) + step)
  }
  if (seconds.size === 0) return null
  return [...seconds.entries()]
    .sort(([a], [b]) => a - b)
    .map(([bpm, total]) => [bpm, roundTo(total, 1)])
}

export const computeTrainingLoadInputs = ({
  power,
  powerSampleSeconds,
  heartRate,
  heartRateSampleSeconds
}: {
  power: ReadonlyArray<number> | null | undefined
  powerSampleSeconds: number
  heartRate: ReadonlyArray<number> | null | undefined
  heartRateSampleSeconds: number
}): TrainingLoadInputs => {
  // A series of zeros (a dead power meter, a trainer reporting 0 W) is no
  // power at all: scoring it would hide the heart-rate fallback behind a load
  // of 0.
  const rawNormalizedPower =
    power && power.length > 0
      ? computeNormalizedPower(power, powerSampleSeconds)
      : null
  const normalizedPower =
    rawNormalizedPower !== null && rawNormalizedPower > 0
      ? rawNormalizedPower
      : null
  const heartRateHistogram =
    heartRate && heartRate.length > 0
      ? computeHeartRateHistogram(heartRate, heartRateSampleSeconds)
      : null
  return {
    powerSeconds:
      normalizedPower !== null && power
        ? roundTo(power.length * powerSampleSeconds, 1)
        : null,
    normalizedPower,
    heartRateSeconds: heartRateHistogram
      ? roundTo(
          heartRateHistogram.reduce((total, [, seconds]) => total + seconds, 0),
          1
        )
      : null,
    heartRateHistogram
  }
}

/** TSS: one hour at FTP scores 100. */
export const powerTrainingLoad = ({
  seconds,
  normalizedPower,
  functionalThresholdPower
}: {
  seconds: number
  normalizedPower: number
  functionalThresholdPower: number
}): number => {
  if (!(functionalThresholdPower > 0) || !(seconds > 0)) return 0
  const intensity = normalizedPower / functionalThresholdPower
  return (seconds * intensity * intensity) / 36
}

const trimpWeight = (reserve: number) =>
  reserve * 0.64 * Math.exp(1.92 * reserve)

/**
 * Banister's TRIMP over the histogram, scaled so an hour at
 * `HEART_RATE_THRESHOLD_RESERVE` of the heart-rate reserve scores 100. Readings
 * at or below resting add nothing, and readings above max count as max.
 */
export const heartRateTrainingLoad = ({
  histogram,
  maxHeartRate,
  restingHeartRate
}: {
  histogram: HeartRateHistogram
  maxHeartRate: number
  restingHeartRate: number
}): number => {
  const reserve = maxHeartRate - restingHeartRate
  if (!(reserve > 0)) return 0
  let trimp = 0
  for (const [bpm, seconds] of histogram) {
    const share = Math.min(1, Math.max(0, (bpm - restingHeartRate) / reserve))
    if (share === 0) continue
    trimp += (seconds / 60) * trimpWeight(share)
  }
  const thresholdHour = 60 * trimpWeight(HEART_RATE_THRESHOLD_RESERVE)
  return (trimp / thresholdHour) * 100
}

/**
 * Whether power can score this activity. FTP is a cycling threshold: running
 * power from a watch or pod sits far above it and would score a run as an
 * all-out ride, so every other sport goes to heart rate.
 */
export const scoresPower = (activityType: string | null): boolean =>
  getGearKindForActivityType(activityType) === 'bike'

/**
 * One activity's load under the given thresholds: power when it is a ride with
 * normalized power and there is an FTP, else heart rate when there is a
 * histogram and a max heart rate, else none.
 */
export const computeTrainingLoad = (
  inputs: TrainingLoadInputs,
  thresholds: TrainingThresholds | null,
  activityType: string | null
): TrainingLoad | null => {
  if (!thresholds) return null
  const { functionalThresholdPower, maxHeartRate } = thresholds
  if (
    scoresPower(activityType) &&
    inputs.normalizedPower !== null &&
    inputs.powerSeconds !== null &&
    functionalThresholdPower !== null &&
    functionalThresholdPower > 0
  ) {
    return {
      load: roundTo(
        powerTrainingLoad({
          seconds: inputs.powerSeconds,
          normalizedPower: inputs.normalizedPower,
          functionalThresholdPower
        }),
        1
      ),
      source: 'power',
      intensityFactor: roundTo(
        inputs.normalizedPower / functionalThresholdPower,
        2
      )
    }
  }
  if (inputs.heartRateHistogram && maxHeartRate !== null && maxHeartRate > 0) {
    const resting =
      thresholds.restingHeartRate !== null &&
      thresholds.restingHeartRate < maxHeartRate
        ? thresholds.restingHeartRate
        : Math.min(DEFAULT_RESTING_HEART_RATE, maxHeartRate - 1)
    return {
      load: roundTo(
        heartRateTrainingLoad({
          histogram: inputs.heartRateHistogram,
          maxHeartRate,
          restingHeartRate: resting
        }),
        1
      ),
      source: 'heart_rate',
      intensityFactor: null
    }
  }
  return null
}

/**
 * The thresholds in effect at `date` (epoch ms): the latest entry that started
 * on or before it. An activity older than the whole history takes the
 * earliest entry, since a value set later is a better guess than none. With no
 * history at all the current settings apply.
 */
export const thresholdsAt = (
  history: ReadonlyArray<DatedTrainingThresholds>,
  date: number,
  current: TrainingThresholds | null
): TrainingThresholds | null => {
  if (history.length === 0) return current
  let earliest = history[0]
  let match: DatedTrainingThresholds | null = null
  for (const entry of history) {
    if (entry.effectiveFrom < earliest.effectiveFrom) earliest = entry
    if (
      entry.effectiveFrom <= date &&
      (match === null || entry.effectiveFrom > match.effectiveFrom)
    ) {
      match = entry
    }
  }
  const chosen = match ?? earliest
  return {
    functionalThresholdPower: chosen.functionalThresholdPower,
    maxHeartRate: chosen.maxHeartRate,
    restingHeartRate: chosen.restingHeartRate
  }
}

export interface DailyTrainingLoad {
  /** Calendar day, `YYYY-MM-DD`. */
  date: string
  load: number
}

export interface TrainingTrendDay {
  date: string
  load: number
  /** Chronic training load (42-day average): fitness. */
  fitness: number
  /** Acute training load (7-day average): fatigue. */
  fatigue: number
  /** Fitness minus fatigue at the end of the day before: form. */
  form: number
}

const nextDay = (date: string) => {
  const next = new Date(`${date}T00:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return next.toISOString().slice(0, 10)
}

/**
 * Fitness, fatigue and form for every day from `from` to `to` (inclusive,
 * `YYYY-MM-DD`), as exponentially weighted averages of the daily loads with
 * the usual 42- and 7-day time constants. Loads before `from` warm the
 * averages up but are not returned, so pass a few months of history ahead of
 * the range you show. Form is yesterday's fitness minus yesterday's fatigue:
 * how fresh you start the day, before its own training.
 */
export const computeTrainingTrend = (
  loads: ReadonlyArray<DailyTrainingLoad>,
  { from, to }: { from: string; to: string }
): TrainingTrendDay[] => {
  if (from > to) return []
  const byDay = new Map<string, number>()
  for (const { date, load } of loads) {
    byDay.set(date, (byDay.get(date) ?? 0) + load)
  }
  const firstLoad = [...byDay.keys()].sort()[0]
  const start = firstLoad && firstLoad < from ? firstLoad : from

  const fitnessDecay = 1 - Math.exp(-1 / FITNESS_TIME_CONSTANT_DAYS)
  const fatigueDecay = 1 - Math.exp(-1 / FATIGUE_TIME_CONSTANT_DAYS)
  let fitness = 0
  let fatigue = 0
  const days: TrainingTrendDay[] = []
  for (let date = start; date <= to; date = nextDay(date)) {
    const form = fitness - fatigue
    const load = byDay.get(date) ?? 0
    fitness += (load - fitness) * fitnessDecay
    fatigue += (load - fatigue) * fatigueDecay
    if (date >= from) {
      days.push({
        date,
        load: roundTo(load, 1),
        fitness: roundTo(fitness, 1),
        fatigue: roundTo(fatigue, 1),
        form: roundTo(form, 1)
      })
    }
  }
  return days
}
