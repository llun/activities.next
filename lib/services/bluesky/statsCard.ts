import { markdownToBlueskyPlainText } from '@/lib/services/bluesky/crosspostText'
import { getActivityPresentation } from '@/lib/services/fitness-files/activityPresentation'
import { getFirstTextLine } from '@/lib/services/fitness-files/activityTitle'
import {
  SPORT_LABELS,
  normalizeActivityTypeToSportKey
} from '@/lib/services/fitness-files/sportTypes'
import { StatusFitnessFile } from '@/lib/types/domain/statusFitnessFile'
import {
  formatFitnessDistance,
  formatFitnessElevation,
  getFitnessPaceOrSpeed
} from '@/lib/utils/fitness'

/**
 * What the stats card on a Bluesky copy of an activity post shows: the sport,
 * the title, up to four figures, the activity's date and this server's
 * domain. No map and nothing from the GPS track.
 */

// Every card's alt text starts with this, which (with its size) is how an
// edit of the copy tells the card, always its last image, from the photos.
export const STATS_CARD_ALT_PREFIX = 'Stats card: '

// The card's size; statsCardImage.ts draws it at this size.
export const STATS_CARD_WIDTH = 1200
export const STATS_CARD_HEIGHT = 675

export interface StatsCardFigure {
  // Shown in small caps above the value ("DISTANCE").
  label: string
  // The value as drawn: numbers large, units small ("1", "h", "38", "m").
  parts: { text: string; unit?: boolean }[]
  // The value as the alt text reads it ("1 h 38 m").
  spoken: string
}

export interface StatsCardContent {
  sport: string
  // Candidates for the title, best first: the post's first line, then the
  // activity file's description. The image draws the first one its font can
  // draw in full and leaves the title out when none fits.
  titles: string[]
  figures: StatsCardFigure[]
  date: string
  domain: string
}

// "42.7 km" -> ["42.7", "km"]: the helpers in lib/utils/fitness.ts end every
// value with one unit after its last space.
const splitUnit = (value: string): StatsCardFigure['parts'] => {
  const at = value.lastIndexOf(' ')
  if (at < 0) return [{ text: value }]
  return [
    { text: value.slice(0, at) },
    { text: value.slice(at + 1), unit: true }
  ]
}

const figure = (
  label: string,
  parts: StatsCardFigure['parts']
): StatsCardFigure => ({
  label,
  parts,
  spoken: parts.map((part) => part.text).join(' ')
})

// "1 h 38 m", "42 m 10 s" or "45 s" ("2 h" and "30 m" when the smaller part
// is zero): the moving time in the card's own form, which reads at a glance
// where "1:38:12" does not.
const durationParts = (seconds: number): StatsCardFigure['parts'] => {
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  const pair = (
    major: number,
    majorUnit: string,
    minor: number,
    minorUnit: string
  ): StatsCardFigure['parts'] => [
    { text: String(major) },
    { text: majorUnit, unit: true },
    ...(minor > 0
      ? [{ text: String(minor) }, { text: minorUnit, unit: true }]
      : [])
  ]
  if (hours > 0) return pair(hours, 'h', minutes, 'm')
  if (minutes > 0) return pair(minutes, 'm', rest, 's')
  return [{ text: String(rest) }, { text: 's', unit: true }]
}

// Emoji the card's font has no glyph for, with the marks that join or modify
// them (variation selectors, skin tones, zero-width joiners, keycaps, flags
// and their tag letters): they are taken out of a title rather than costing
// the card its title. ©, ® and ™ are pictographic too, but the font has them.
const EMOJI_PATTERN =
  /(?![©®™])\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[\u{E0020}-\u{E007F}]|\u200D|\uFE0E|\uFE0F|\u20E3/gu

const withoutEmoji = (title: string) =>
  title.replace(EMOJI_PATTERN, '').replace(/\s+/g, ' ').trim()

const isSwim = (activityType?: string) =>
  (activityType ?? '').toLowerCase().includes('swim')

// The noun the app's own chips use ("Ride", "Run"), else the caption a
// published post uses for sports with no gear ("Swimming").
const sportLabel = (activityType?: string) => {
  const key = normalizeActivityTypeToSportKey(activityType)
  return key ? SPORT_LABELS[key] : getActivityPresentation(activityType).label
}

// "Thu 8 Oct 2026", in UTC: nothing records the zone the activity was in.
const formatCardDate = (time: number) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  }).formatToParts(new Date(time))
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? ''
  // en-GB writes September "Sept"; the card keeps every month to three.
  const month = part('month').slice(0, 3)
  return `${part('weekday')} ${part('day')} ${month} ${part('year')}`
}

/**
 * The card for a post's activity, or null when the post gets none: only an
 * activity that finished processing and has a distance (rides, runs, walks,
 * hikes, swims and any other sport with one) has a card.
 */
export const getStatsCardContent = ({
  fitness,
  text,
  createdAt,
  domain
}: {
  fitness?: StatusFitnessFile
  // The post's stored text (Markdown).
  text: string
  createdAt: number
  domain: string
}): StatsCardContent | null => {
  if (!fitness || fitness.processingStatus !== 'completed') return null
  const distance = formatFitnessDistance(fitness.totalDistanceMeters)
  if (!distance) return null

  const figures: StatsCardFigure[] = [figure('Distance', splitUnit(distance))]

  const moving =
    typeof fitness.movingTimeSeconds === 'number' &&
    fitness.movingTimeSeconds > 0
      ? fitness.movingTimeSeconds
      : null
  const duration =
    moving ??
    (typeof fitness.totalDurationSeconds === 'number' &&
    fitness.totalDurationSeconds > 0
      ? fitness.totalDurationSeconds
      : null)
  if (duration) {
    figures.push(
      figure(moving ? 'Moving time' : 'Time', durationParts(duration))
    )
  }

  // Swims have no climbing; nor does an activity that recorded none.
  const climbing = isSwim(fitness.activityType)
    ? null
    : formatFitnessElevation(fitness.elevationGainMeters)
  if (climbing) figures.push(figure('Climbing', splitUnit(climbing)))

  // Pace for runs, walks, hikes and swims, speed for everything else.
  const paceOrSpeed = getFitnessPaceOrSpeed({
    distanceMeters: fitness.totalDistanceMeters,
    durationSeconds: fitness.totalDurationSeconds,
    movingTimeSeconds: fitness.movingTimeSeconds,
    activityType: fitness.activityType
  })
  if (paceOrSpeed) {
    figures.push(
      figure(
        paceOrSpeed.label === 'Pace' ? 'Avg pace' : 'Avg speed',
        splitUnit(paceOrSpeed.value)
      )
    )
  }

  // Composed (NFC), so a letter typed with a separate accent mark is the one
  // character the font has, and without emoji.
  const titles = [
    getFirstTextLine(markdownToBlueskyPlainText(text)),
    getFirstTextLine(fitness.description)
  ]
    .filter((title): title is string => Boolean(title))
    .map((title) => withoutEmoji(title.normalize('NFC')))
    .filter(Boolean)

  return {
    sport: sportLabel(fitness.activityType),
    titles,
    figures,
    date: formatCardDate(fitness.activityStartTime ?? createdAt),
    domain
  }
}

/** The card's alt text, starting with STATS_CARD_ALT_PREFIX. */
export const buildStatsCardAlt = (
  content: StatsCardContent,
  title: string | null
): string => {
  const figures = content.figures
    .map((entry) => `${entry.label.toLowerCase()} ${entry.spoken}`)
    .join(', ')
  return `${STATS_CARD_ALT_PREFIX}${content.sport}${
    title ? `, ${title}` : ''
  }. ${figures.charAt(0).toUpperCase()}${figures.slice(1)}. ${content.date}, ${
    content.domain
  }.`
}

/**
 * Whether a Bluesky image (from a record's embed) is a stats card: its alt
 * text starts with STATS_CARD_ALT_PREFIX and it has the card's size.
 */
export const isStatsCardImage = (image: unknown): boolean => {
  if (typeof image !== 'object' || image === null) return false
  const { alt, aspectRatio } = image as {
    alt?: unknown
    aspectRatio?: { width?: unknown; height?: unknown }
  }
  return (
    typeof alt === 'string' &&
    alt.startsWith(STATS_CARD_ALT_PREFIX) &&
    aspectRatio?.width === STATS_CARD_WIDTH &&
    aspectRatio?.height === STATS_CARD_HEIGHT
  )
}
