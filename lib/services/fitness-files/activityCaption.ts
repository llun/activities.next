import type { FitnessActivityData } from '@/lib/services/fitness-files/activityData'
import { getActivityPresentation } from '@/lib/services/fitness-files/activityPresentation'
import { getGearKindForActivityType } from '@/lib/services/fitness-files/sportTypes'

export const formatCaptionDistance = (distanceMeters: number) => {
  const kilometers = distanceMeters / 1000
  if (kilometers >= 10) {
    return `${kilometers.toFixed(1)} km`
  }

  return `${kilometers.toFixed(2)} km`
}

const formatCaptionDuration = (durationSeconds: number) => {
  const totalSeconds = Math.max(0, Math.round(durationSeconds))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds
      .toString()
      .padStart(2, '0')} hr`
  }

  return `${minutes}:${seconds.toString().padStart(2, '0')} min`
}

const positive = (value: number | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

/** Climbing worth saying: a whole metre or more. */
export const getCaptionClimbingMeters = (
  data: Pick<FitnessActivityData, 'elevationGainMeters'>
): number | null => {
  const gain = data.elevationGainMeters
  return positive(gain) && Math.round(gain) >= 1 ? Math.round(gain) : null
}

/**
 * Whether an activity is a ride, the sport whose posts carry climbing, the
 * opt-in averages and the elevation band. The stored key, not the raw
 * spelling: a handcycle or velomobile ride is still a ride here.
 */
export const isRideActivity = (
  data: Pick<FitnessActivityData, 'activityType' | 'rawActivityType'>
) =>
  getGearKindForActivityType(data.activityType ?? data.rawActivityType) ===
  'bike'

const getRideAverages = (data: FitnessActivityData): string[] => {
  const parts: string[] = []
  const seconds = positive(data.movingTimeSeconds)
    ? data.movingTimeSeconds
    : data.totalDurationSeconds
  if (positive(data.totalDistanceMeters) && positive(seconds)) {
    const kmh = data.totalDistanceMeters / 1000 / (seconds / 3600)
    if (Number.isFinite(kmh)) parts.push(`${kmh.toFixed(1)} km/h`)
  }
  if (positive(data.avgPower)) parts.push(`${Math.round(data.avgPower)} W`)
  if (positive(data.avgHeartRate)) {
    parts.push(`${Math.round(data.avgHeartRate)} bpm`)
  }
  return parts
}

export interface ActivityCaptionOptions {
  /** The owner's "add averages to ride captions" switch. */
  captionAverages?: boolean
}

/**
 * The text of the post an uploaded activity publishes when the uploader wrote
 * none: "🚴 Cycling — 62.4 km in 2:05:00 hr". A ride adds its climbing
 * ("· 540 m climbing") and, when the owner turned the switch on, its average
 * speed, power and heart rate. The caption never names a place.
 */
export const buildActivitySummary = (
  data: FitnessActivityData,
  { captionAverages = false }: ActivityCaptionOptions = {}
): string => {
  // The RAW spelling in preference to the stored key: `activityType` has
  // already been collapsed for gear ("which bike or which shoes"), which turns
  // a handcycle ride into a plain `ride`. The Strava importer captions from its
  // own raw `sport_type`, so reading the key here made the two import paths
  // caption the same activity differently.
  const { label, emoji } = getActivityPresentation(
    data.rawActivityType ?? data.activityType
  )

  const base = `${emoji} ${label}`

  const parts: string[] = []
  if (data.totalDistanceMeters > 0 && data.totalDurationSeconds > 0) {
    parts.push(
      `${formatCaptionDistance(data.totalDistanceMeters)} in ${formatCaptionDuration(data.totalDurationSeconds)}`
    )
  } else if (data.totalDistanceMeters > 0) {
    parts.push(formatCaptionDistance(data.totalDistanceMeters))
  } else if (data.totalDurationSeconds > 0) {
    parts.push(formatCaptionDuration(data.totalDurationSeconds))
  }

  if (isRideActivity(data)) {
    const climbing = getCaptionClimbingMeters(data)
    if (climbing !== null) parts.push(`${climbing} m climbing`)
    if (captionAverages) parts.push(...getRideAverages(data))
  }

  return parts.length > 0 ? `${base} — ${parts.join(' · ')}` : base
}

/**
 * The alt text of a ride's route map when no AI description was written:
 * "Route map of a 62.4 km ride with 540 m of climbing". Only the sport,
 * distance and climbing, never a place. Null for anything that is not a ride
 * with a distance, which keeps the map's plain name as before.
 */
export const buildRideRouteMapAltText = (
  data: FitnessActivityData
): string | null => {
  if (!isRideActivity(data) || !positive(data.totalDistanceMeters)) return null
  const distance = formatCaptionDistance(data.totalDistanceMeters)
  const climbing = getCaptionClimbingMeters(data)
  return climbing !== null
    ? `Route map of a ${distance} ride with ${climbing} m of climbing`
    : `Route map of a ${distance} ride`
}
