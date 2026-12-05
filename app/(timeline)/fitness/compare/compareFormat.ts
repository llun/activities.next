import type { CompareAxis, CompareMetric } from '@/lib/fitness/compareStreams'
import { formatFitnessDuration } from '@/lib/utils/fitness'

const MINUS = '−'

/** Seconds as M:SS or H:MM:SS, with a real minus sign before the start. */
export const formatSignedDuration = (seconds: number): string => {
  const rounded = Math.round(seconds)
  const text =
    formatFitnessDuration(Math.abs(rounded), { fallback: '0:00' }) ?? '0:00'
  return rounded < 0 ? `${MINUS}${text}` : text
}

/** A position on the shared x axis, as its tick label reads. */
export const formatAxisValue = (axis: CompareAxis, value: number): string => {
  if (axis === 'distance') {
    const km = value / 1000
    return `${km.toFixed(km >= 10 ? 0 : 1)} km`
  }
  return formatSignedDuration(value)
}

const METRIC_DIGITS: Record<CompareMetric, number> = {
  power: 0,
  heartRate: 0,
  cadence: 0,
  speed: 1,
  altitude: 0
}

export const formatMetricValue = (
  metric: CompareMetric,
  value: number
): string => (Number(value.toFixed(METRIC_DIGITS[metric])) + 0).toString()

/** A difference with its sign: "+12", "−3", "0". */
export const formatSignedNumber = (value: number, digits = 0): string => {
  const rounded = Number(value.toFixed(digits)) + 0
  if (rounded === 0) return (0).toFixed(digits)
  return rounded > 0
    ? `+${rounded.toFixed(digits)}`
    : `${MINUS}${Math.abs(rounded).toFixed(digits)}`
}

/** A file offset on the stepper: "+4 s", "−12 s", "0 s". */
export const formatOffset = (seconds: number): string =>
  `${formatSignedNumber(seconds)} s`

// Dates print in the viewer's own zone only after hydration (UTC before), so
// the server's text and the first client render agree.
const localDate = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric'
})
const utcDate = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC'
})

export const formatFileDate = (
  time: number | null,
  hasHydrated: boolean
): string | null =>
  time === null ? null : (hasHydrated ? localDate : utcDate).format(time)
