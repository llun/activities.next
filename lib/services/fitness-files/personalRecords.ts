import type {
  FitnessActivityTotals,
  FitnessPersonalRecord
} from '@/lib/database/domains/fitnessBestEffort/types'
import type { Database } from '@/lib/database/types'
import {
  BEST_EFFORT_DURATIONS,
  FTP_FROM_TWENTY_MINUTES,
  type FitnessRecordEntry,
  type FitnessRecords,
  type FitnessRecordsRange,
  RIDE_EFFORT_DISTANCES,
  RUN_EFFORT_DISTANCES,
  isFitnessRecordsYear
} from '@/lib/fitness/bestEfforts'
import {
  dateKeyParts,
  localDateKeyAt,
  startOfLocalDay,
  toDateKey
} from '@/lib/fitness/calendar/localDay'
import { getActivityTitle } from '@/lib/services/fitness-files/activityTitle'
import { getGearKindForActivityType } from '@/lib/services/fitness-files/sportTypes'
import { StatusType } from '@/lib/types/domain/status'
import type { Status } from '@/lib/types/domain/status'
import { getStatusDetailPath } from '@/lib/utils/getStatusDetailPath'

const DAY_MS = 24 * 60 * 60 * 1000

/** The year an instant falls in, in the zone. */
const localYearAt = (ms: number, timeZone: string) =>
  dateKeyParts(localDateKeyAt(ms, timeZone)).year

/** The first instant of 1 January of a year, in the zone. */
const startOfLocalYear = (year: number, timeZone: string) =>
  startOfLocalDay(toDateKey(year, 1, 1), timeZone)

/**
 * Where a range starts: nothing for all time, 1 January of the current year,
 * or 90 days back from now. A calendar year starts on its 1 January. Years
 * are the viewer's own, in `timeZone` (UTC when none is given).
 */
export const getRecordsRangeStart = (
  range: FitnessRecordsRange,
  now: number,
  timeZone = 'UTC'
): number | null => {
  if (range === 'year') {
    return startOfLocalYear(localYearAt(now, timeZone), timeZone)
  }
  if (range === '90d') return now - 90 * DAY_MS
  if (isFitnessRecordsYear(range)) {
    return startOfLocalYear(Number(range), timeZone)
  }
  return null
}

/** Where a range ends: the next 1 January for a calendar year, else open. */
export const getRecordsRangeEnd = (
  range: FitnessRecordsRange,
  timeZone = 'UTC'
): number | null =>
  isFitnessRecordsYear(range)
    ? startOfLocalYear(Number(range) + 1, timeZone)
    : null

const isRide = (activity: { activityType: string | null }) =>
  getGearKindForActivityType(activity.activityType) === 'bike'

/** The calendar years of these activities in the zone, newest first. */
export const activityYears = (
  activities: Pick<FitnessActivityTotals, 'activityDate'>[],
  timeZone = 'UTC'
) =>
  [
    ...new Set(
      activities.map((activity) => localYearAt(activity.activityDate, timeZone))
    )
  ].sort((a, b) => b - a)

type BestRide = { activity: FitnessActivityTotals; value: number }

/**
 * A power curve that never rises with duration. Within one activity a shorter
 * best is always at least a longer one, so the same holds across activities;
 * but files processed before the curve's durations were stored hold only the
 * Best power five, so until the backfill rewrites them a long duration can
 * out-score a shorter one read from newer files. A longer best is a floor for
 * every shorter duration, so carry it down.
 */
export const monotonePowerCurve = (
  curve: { seconds: number; watts: number }[]
) => {
  const points = curve
    .map(({ seconds, watts }) => ({ seconds, watts }))
    .sort((a, b) => a.seconds - b.seconds)
  for (let index = points.length - 2; index >= 0; index -= 1) {
    points[index].watts = Math.max(points[index].watts, points[index + 1].watts)
  }
  return points
}

/** The ride with the highest value, the earlier one on a tie. */
const bestRide = (
  activities: FitnessActivityTotals[],
  value: (activity: FitnessActivityTotals) => number | null
) => {
  let best: BestRide | null = null
  for (const activity of activities) {
    if (!isRide(activity)) continue
    const current = value(activity)
    if (current === null || !(current > 0)) continue
    if (
      !best ||
      current > best.value ||
      (current === best.value &&
        activity.activityDate < best.activity.activityDate)
    ) {
      best = { activity, value: current }
    }
  }
  return best
}

type RecordSource = Pick<
  FitnessPersonalRecord,
  'statusId' | 'activityDate' | 'description' | 'fileName'
> & { value: number }

/**
 * The actor's own records over a range: every power duration, run distance
 * and ride distance in order, the longest ride and the most climbing, each
 * with its best value and the post it came from (nulls when nothing in the
 * range has one); the range's power curve beside the all-time one, and an
 * FTP estimate from the range's 20-minute best. Owner-only by construction:
 * it reads the actor's own efforts and activities and links only posts the
 * actor wrote.
 */
export const getFitnessRecords = async (
  database: Pick<
    Database,
    | 'getFitnessPersonalRecords'
    | 'getFitnessPowerCurve'
    | 'getFitnessActivityTotals'
    | 'getFitnessSettings'
    | 'getStatusesByIds'
    | 'getFitnessFile'
  >,
  {
    actorId,
    range,
    now = Date.now(),
    timeZone = 'UTC'
  }: {
    actorId: string
    range: FitnessRecordsRange
    now?: number
    /** The viewer's zone, which the calendar years are read in. */
    timeZone?: string
  }
): Promise<FitnessRecords> => {
  const since = getRecordsRangeStart(range, now, timeZone)
  const until = getRecordsRangeEnd(range, timeZone)
  const [records, powerCurve, allTimePowerCurve, allActivities, settings] =
    await Promise.all([
      database.getFitnessPersonalRecords({ actorId, since, until }),
      database.getFitnessPowerCurve({ actorId, since, until }),
      since === null && until === null
        ? null
        : database.getFitnessPowerCurve({ actorId }),
      database.getFitnessActivityTotals({ actorId }),
      database.getFitnessSettings({ actorId, serviceType: 'general' })
    ])
  const activities = allActivities.filter(
    (activity) =>
      (since === null || activity.activityDate >= since) &&
      (until === null || activity.activityDate < until)
  )
  const longest = bestRide(
    activities,
    (activity) => activity.totalDistanceMeters
  )
  const climbing = bestRide(
    activities,
    (activity) => activity.elevationGainMeters
  )

  const statusIds = [
    ...new Set([
      ...records.map((record) => record.statusId),
      ...[longest, climbing].flatMap((best) =>
        best ? [best.activity.statusId] : []
      )
    ])
  ]
  // The owner reads their own posts whatever their visibility, as the
  // calendar day details do.
  // The totals carry only numbers; the two winners' own names (for their
  // titles) are read one file each.
  const winners = [
    ...new Set(
      [longest, climbing].flatMap((best) =>
        best ? [best.activity.fitnessFileId] : []
      )
    )
  ]
  const [statuses, winnerFiles] = await Promise.all([
    statusIds.length > 0
      ? database.getStatusesByIds({
          statusIds,
          currentActorId: actorId,
          withReplies: false
        })
      : [],
    Promise.all(winners.map((id) => database.getFitnessFile({ id })))
  ])
  const winnerFilesById = new Map(
    winnerFiles.flatMap((file) => (file ? [[file.id, file] as const] : []))
  )
  const statusesById = new Map<string, Status>(
    statuses.map((status) => [status.id, status])
  )

  const toEntry = (
    key: number,
    record: RecordSource | undefined | null
  ): FitnessRecordEntry => {
    const post = record ? statusesById.get(record.statusId) : undefined
    if (
      !record ||
      !post ||
      post.actorId !== actorId ||
      post.type === StatusType.enum.Announce
    ) {
      return { key, value: null, activity: null }
    }
    const statusPath = getStatusDetailPath(post)
    if (!statusPath) return { key, value: null, activity: null }
    return {
      key,
      value: record.value,
      activity: {
        statusId: post.id,
        statusPath,
        title: getActivityTitle({
          postSummary: post.summary,
          postText: post.text,
          description: record.description,
          fileName: record.fileName
        }),
        activityDate: record.activityDate
      }
    }
  }
  const toEntries = (kind: 'power' | 'distance' | 'ride', keys: number[]) =>
    keys.map((key) =>
      toEntry(
        key,
        records.find((item) => item.kind === kind && item.key === key)
      )
    )
  const fromActivity = (best: BestRide | null) => {
    if (!best) return toEntry(0, null)
    const file = winnerFilesById.get(best.activity.fitnessFileId)
    return toEntry(0, {
      statusId: best.activity.statusId,
      activityDate: best.activity.activityDate,
      description: file?.description ?? null,
      // A file deleted since the totals were read still names its row.
      fileName: file?.fileName ?? 'Ride',
      value: best.value
    })
  }

  const power = toEntries('power', BEST_EFFORT_DURATIONS)
  const twentyMinutes = power.find((entry) => entry.key === 1200)

  return {
    range,
    years: activityYears(allActivities, timeZone),
    power,
    distance: toEntries('distance', RUN_EFFORT_DISTANCES),
    rideLongest: fromActivity(longest),
    rideClimbing: fromActivity(climbing),
    rideDistance: toEntries('ride', RIDE_EFFORT_DISTANCES),
    powerCurve: monotonePowerCurve(powerCurve),
    allTimePowerCurve: monotonePowerCurve(allTimePowerCurve ?? powerCurve),
    ftpEstimate:
      twentyMinutes && twentyMinutes.value !== null
        ? {
            watts: Math.round(twentyMinutes.value * FTP_FROM_TWENTY_MINUTES),
            twentyMinutes
          }
        : null,
    zones: {
      functionalThresholdPower: settings?.functionalThresholdPower ?? null,
      maxHeartRate: settings?.maxHeartRate ?? null,
      restingHeartRate: settings?.restingHeartRate ?? null
    }
  }
}

/**
 * For each of a post's files, the power durations where the file's own effort
 * equals the owner's all-time best: the activity page's PR badges. Read only
 * for the owner, and nothing else from the records leaves the server.
 */
export const getPersonalRecordDurations = async (
  database: Pick<
    Database,
    'getFitnessPersonalRecords' | 'getFitnessBestEfforts'
  >,
  { actorId, fitnessFileIds }: { actorId: string; fitnessFileIds: string[] }
): Promise<Record<string, number[]>> => {
  if (fitnessFileIds.length === 0) return {}
  const [records, efforts] = await Promise.all([
    database.getFitnessPersonalRecords({ actorId }),
    database.getFitnessBestEfforts({ fitnessFileIds })
  ])
  const result: Record<string, number[]> = {}
  for (const effort of efforts) {
    if (effort.kind !== 'power') continue
    const best = records.find(
      (record) => record.kind === 'power' && record.key === effort.key
    )
    if (!best || effort.value !== best.value) continue
    ;(result[effort.fitnessFileId] ??= []).push(effort.key)
  }
  return result
}
