import type { Database } from '@/lib/database/types'
import {
  type DateKey,
  addDays,
  localDateKeyAt,
  localDayWindow,
  weekdayMon0
} from '@/lib/fitness/calendar/localDay'
import type { FitnessWindowActivity } from '@/lib/fitness/calendar/types'
import {
  type DailyTrainingLoad,
  computeTrainingLoad,
  computeTrainingTrend,
  thresholdsAt
} from '@/lib/fitness/trainingLoad'
import {
  FITNESS_TRAINING_RANGE_DAYS,
  type FitnessTrainingRange,
  type FitnessTrainingSummary,
  type TrainingSportGroup,
  type TrainingWeek
} from '@/lib/fitness/trainingSummary'
import { normalizeActivityTypeToSportKey } from '@/lib/services/fitness-files/sportTypes'
import { getTrainingZoneSettings } from '@/lib/services/fitness-files/trainingZoneSettings'

/** The window query's largest page. */
const WINDOW_PAGE_SIZE = 100

export const trainingSportGroup = (
  activityType: string | null
): TrainingSportGroup => {
  switch (normalizeActivityTypeToSportKey(activityType)) {
    case 'ride':
    case 'gravel_ride':
    case 'mountain_bike_ride':
    case 'ebike_ride':
    case 'virtual_ride':
      return 'ride'
    case 'run':
    case 'trail_run':
      return 'run'
    case 'walk':
    case 'hike':
      return 'walk'
    default:
      return 'other'
  }
}

const roundTo = (value: number, digits: number) => {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

const mondayOf = (key: DateKey): DateKey => addDays(key, -weekdayMon0(key))

const readActivities = async (
  database: Database,
  actorId: string,
  startDate: number,
  endDate: number
): Promise<FitnessWindowActivity[]> => {
  const activities: FitnessWindowActivity[] = []
  for (let offset = 0; ; offset += WINDOW_PAGE_SIZE) {
    const page = await database.getFitnessActivitiesInWindow({
      actorId,
      startDate,
      endDate,
      limit: WINDOW_PAGE_SIZE,
      offset
    })
    activities.push(...page.activities)
    if (!page.hasMore || page.activities.length === 0) return activities
  }
}

/**
 * The owner's training load for the Training page: every countable activity
 * scored with the thresholds that applied on its day, summed per local day in
 * the viewer's zone, and fitness, fatigue and form from those days. Loads
 * from before the range warm the averages up. Weekly volume counts every
 * countable activity's moving time, whether it has a load or not.
 */
export const getFitnessTrainingSummary = async (
  database: Database,
  {
    actorId,
    range,
    timeZone,
    now = Date.now()
  }: {
    actorId: string
    range: FitnessTrainingRange
    timeZone: string
    now?: number
  }
): Promise<FitnessTrainingSummary> => {
  const to = localDateKeyAt(now, timeZone)
  const from = addDays(to, -(FITNESS_TRAINING_RANGE_DAYS[range] - 1))
  const firstWeek = mondayOf(from)
  const thisMonday = mondayOf(to)
  const { endMs } = localDayWindow(to, to, timeZone)
  const { startMs: weeksStartMs } = localDayWindow(firstWeek, to, timeZone)
  const { startMs: rangeStartMs } = localDayWindow(from, to, timeZone)
  const { startMs: thisWeekStartMs } = localDayWindow(thisMonday, to, timeZone)

  const [loads, history, zones, activities] = await Promise.all([
    database.getFitnessFileLoads({ actorId, until: endMs }),
    database.getFitnessThresholdHistory({ actorId }),
    getTrainingZoneSettings(database, actorId),
    readActivities(database, actorId, weeksStartMs, endMs)
  ])

  const current = zones
    ? {
        functionalThresholdPower: zones.functionalThresholdPower ?? null,
        maxHeartRate: zones.maxHeartRate ?? null,
        restingHeartRate: zones.restingHeartRate ?? null
      }
    : null

  const scored = new Set<string>()
  const byDay = new Map<string, number>()
  for (const stored of loads) {
    const load = computeTrainingLoad(
      stored,
      thresholdsAt(history, stored.activityDate, current),
      stored.activityType
    )
    if (!load) continue
    scored.add(stored.fitnessFileId)
    const day = localDateKeyAt(stored.activityDate, timeZone)
    byDay.set(day, (byDay.get(day) ?? 0) + load.load)
  }
  const dailyLoads: DailyTrainingLoad[] = [...byDay].map(([date, load]) => ({
    date,
    load
  }))
  const days = computeTrainingTrend(dailyLoads, { from, to })
  const today = days[days.length - 1]

  const weeks = new Map<string, TrainingWeek>()
  for (let week = firstWeek; week <= thisMonday; week = addDays(week, 7)) {
    weeks.set(week, { weekStart: week, seconds: {} })
  }
  let thisWeekSeconds = 0
  let activitiesWithoutLoad = 0
  for (const activity of activities) {
    const seconds = activity.totalDurationSeconds ?? 0
    const week = weeks.get(
      mondayOf(localDateKeyAt(activity.startTime, timeZone))
    )
    if (week && seconds > 0) {
      const group = trainingSportGroup(activity.activityType)
      week.seconds[group] = (week.seconds[group] ?? 0) + seconds
    }
    if (activity.startTime >= thisWeekStartMs) thisWeekSeconds += seconds
    // An activity whose post is gone is not in the load either way.
    if (
      activity.startTime >= rangeStartMs &&
      activity.statusId !== null &&
      !scored.has(activity.id)
    ) {
      activitiesWithoutLoad += 1
    }
  }

  const hasThresholds = [current, ...history].some(
    (values) =>
      Boolean(values?.functionalThresholdPower) || Boolean(values?.maxHeartRate)
  )

  return {
    range,
    from,
    to,
    days,
    current:
      byDay.size > 0 && today
        ? { fitness: today.fitness, fatigue: today.fatigue, form: today.form }
        : null,
    thisWeek: {
      load: roundTo(
        days
          .filter((day) => day.date >= thisMonday)
          .reduce((sum, day) => sum + day.load, 0),
        1
      ),
      seconds: thisWeekSeconds
    },
    weeks: [...weeks.values()],
    activitiesWithoutLoad,
    hasThresholds
  }
}
