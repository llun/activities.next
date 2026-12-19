/**
 * The app's one set of date formats, so every surface writes a date the same
 * way ("12 Dec 2026", never "12/12/2026", "Dec 12, 2026" or "2026-12-12"):
 *
 * - `formatDate`: "12 Dec 2026" (`{ year: false }`: "12 Dec")
 * - `formatDateWithWeekday`: "Fri 12 Dec 2026" (`{ year: false }`: "Fri 12 Dec")
 * - `formatDateTime`: "12 Dec 2026, 09:22" (24-hour clock)
 * - `formatMonthYear`: "Dec 2026"
 * - `formatCompactRelativeTime`: "now", "35m", "2h", "3d", "2w", "4mo", "1y"
 * - `toDateTimeAttribute`: the ISO string for a `<time dateTime>`
 *
 * The month and weekday names are this module's own English abbreviations, not
 * `Intl`'s, whose output varies with the engine's ICU ("Sep" or "Sept", "Oct 4,
 * 3:05 PM" or "Oct 4 at 3:05 PM"), so the server and the browser always print
 * the same text for the same zone.
 *
 * `timeZone` picks the zone the date is read in: `'UTC'`, a named IANA zone, or
 * nothing for the zone of the runtime (the server's on the server, the
 * viewer's in the browser). A Client Component that wants the viewer's zone
 * renders UTC until hydration and the local zone after it: `FormattedTime`
 * (`lib/components/formatted-time.tsx`) does that (see "Date Serialization in
 * Server Components" in docs/architecture.md). A calendar day stored as UTC
 * midnight (a gear purchase date, a photo's wall-clock capture day) is always
 * read in `'UTC'`.
 *
 * Pure and dependency-free: it ships on the home route, whose bundle is tight.
 */

export type DateInput = Date | number | string

export interface DateFormatOptions {
  /** `'UTC'`, an IANA zone name, or omitted for the runtime's own zone. */
  timeZone?: string
}

export interface DayFormatOptions extends DateFormatOptions {
  /** Leave the year off ("12 Dec"). Defaults to true. */
  year?: boolean
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

interface DateParts {
  year: number
  /** 0 for January. */
  month: number
  day: number
  /** 0 for Sunday. */
  weekday: number
  hour: number
  minute: number
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>()

// Only the numeric fields are read from `Intl`, which every engine prints the
// same way once the numbering system and the hour cycle are pinned.
const zoneFormatter = (timeZone: string) => {
  let formatter = zoneFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric'
    })
    if (zoneFormatters.size >= 32) zoneFormatters.clear()
    zoneFormatters.set(timeZone, formatter)
  }
  return formatter
}

const toDate = (value: DateInput) =>
  value instanceof Date ? value : new Date(value)

const getParts = (date: Date, timeZone?: string): DateParts => {
  if (timeZone === undefined) {
    return {
      year: date.getFullYear(),
      month: date.getMonth(),
      day: date.getDate(),
      weekday: date.getDay(),
      hour: date.getHours(),
      minute: date.getMinutes()
    }
  }
  if (timeZone === 'UTC') {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth(),
      day: date.getUTCDate(),
      weekday: date.getUTCDay(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes()
    }
  }
  const values: Record<string, number> = {}
  for (const part of zoneFormatter(timeZone).formatToParts(date)) {
    if (part.type !== 'literal') values[part.type] = Number(part.value)
  }
  const { year, month, day } = values
  return {
    year,
    month: month - 1,
    day,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
    hour: values.hour % 24,
    minute: values.minute
  }
}

const pad = (value: number) => String(value).padStart(2, '0')

// An invalid date prints as an em dash rather than "NaN undefined NaN".
const INVALID = '—'

const dayText = ({ day, month, year }: DateParts, withYear: boolean) =>
  withYear ? `${day} ${MONTHS[month]} ${year}` : `${day} ${MONTHS[month]}`

const withParts =
  <O extends DateFormatOptions>(
    render: (parts: DateParts, options: O) => string
  ) =>
  (value: DateInput, options = {} as O): string => {
    const date = toDate(value)
    if (Number.isNaN(date.getTime())) return INVALID
    return render(getParts(date, options.timeZone), options)
  }

/** "12 Dec 2026", or "12 Dec" with `{ year: false }`. */
export const formatDate = withParts<DayFormatOptions>((parts, options) =>
  dayText(parts, options.year !== false)
)

/** "Fri 12 Dec 2026", or "Fri 12 Dec" with `{ year: false }`. */
export const formatDateWithWeekday = withParts<DayFormatOptions>(
  (parts, options) =>
    `${WEEKDAYS[parts.weekday]} ${dayText(parts, options.year !== false)}`
)

/** "12 Dec 2026, 09:22". */
export const formatDateTime = withParts<DateFormatOptions>(
  (parts) => `${dayText(parts, true)}, ${pad(parts.hour)}:${pad(parts.minute)}`
)

/** "09:22": a time of day on a page that already gives the day. */
export const formatClockTime = withParts<DateFormatOptions>(
  (parts) => `${pad(parts.hour)}:${pad(parts.minute)}`
)

/** "Dec 2026". */
export const formatMonthYear = withParts<DateFormatOptions>(
  ({ month, year }) => `${MONTHS[month]} ${year}`
)

/**
 * The ISO string for a `<time dateTime>`; `undefined` for an invalid date, so
 * React leaves the attribute off rather than writing an empty, invalid one.
 */
export const toDateTimeAttribute = (value: DateInput): string | undefined => {
  const date = toDate(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const MONTH = 30 * DAY
const YEAR = 365 * DAY

/**
 * The compact relative time a post header and a notification row show ("35m",
 * "2h", "3d"), as drawn on the design system's Post card board.
 *
 * Both arguments are explicit, so a caller can pass the server-provided
 * `currentTime` and render the same text on the server and in the browser (see
 * "Date Serialization in Server Components" in docs/architecture.md). The
 * output depends only on the difference between the two, never on a time zone
 * or the viewer's locale, which is why units run on past a week as weeks,
 * months and years instead of switching to a calendar date.
 *
 * Under a minute, and a timestamp slightly ahead of `now` (clock skew between
 * the origin server and this one), read "now". Units are truncated, never
 * rounded, so "59m" is followed by "1h" and not the other way round.
 */
export const formatCompactRelativeTime = (
  date: DateInput,
  now: DateInput
): string => {
  const delta = toDate(now).getTime() - toDate(date).getTime()

  if (!(delta >= MINUTE)) return 'now'
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m`
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h`
  if (delta < WEEK) return `${Math.floor(delta / DAY)}d`
  if (delta < MONTH) return `${Math.floor(delta / WEEK)}w`
  if (delta < YEAR) return `${Math.min(11, Math.floor(delta / MONTH))}mo`
  return `${Math.floor(delta / YEAR)}y`
}
