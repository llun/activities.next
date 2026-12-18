import type { Database } from '@/lib/database/types'
import {
  type DateKey,
  instantAtLocalWallTime as wallTime
} from '@/lib/fitness/calendar/localDay'
import type { FitnessWindowActivity } from '@/lib/fitness/calendar/types'

import {
  getFitnessTrainingSummary,
  trainingSportGroup
} from './trainingSummary'

const ZONE = 'Europe/Ljubljana'
// Thursday 10 December 2026, 12:00 in Ljubljana.
const instantAtLocalWallTime = (key: string, time: string, zone: string) =>
  wallTime(key as DateKey, time, zone)

const NOW = instantAtLocalWallTime('2026-12-10', '12:00', ZONE)

const at = (date: string, time = '09:00') =>
  instantAtLocalWallTime(date, time, ZONE)

const activity = (
  id: string,
  date: string,
  activityType: string,
  seconds: number,
  time?: string
): FitnessWindowActivity => ({
  id,
  statusId: `status-${id}`,
  activityType,
  startTime: at(date, time),
  totalDistanceMeters: null,
  totalDurationSeconds: seconds,
  elevationGainMeters: null,
  description: null,
  fileName: `${id}.fit`
})

const rideLoad = (id: string, date: string, time?: string) => ({
  fitnessFileId: id,
  statusId: `status-${id}`,
  activityType: 'cycling',
  activityDate: at(date, time),
  powerSeconds: 3600,
  normalizedPower: 250,
  heartRateSeconds: null,
  heartRateHistogram: null
})

const makeDatabase = ({
  loads = [],
  history = [],
  settings = { functionalThresholdPower: 250, maxHeartRate: 186 },
  activities = []
}: {
  loads?: ReturnType<typeof rideLoad>[]
  history?: Awaited<ReturnType<Database['getFitnessThresholdHistory']>>
  settings?: Record<string, number | null> | null
  activities?: FitnessWindowActivity[]
}) => {
  const database = {
    getFitnessFileLoads: vi.fn().mockResolvedValue(loads),
    getFitnessThresholdHistory: vi.fn().mockResolvedValue(history),
    getFitnessSettings: vi.fn().mockResolvedValue(settings),
    getFitnessActivitiesInWindow: vi.fn(
      async ({
        startDate,
        endDate,
        limit,
        offset
      }: {
        startDate: number
        endDate: number
        limit: number
        offset: number
      }) => {
        const inWindow = activities.filter(
          (item) => item.startTime >= startDate && item.startTime < endDate
        )
        return {
          activities: inWindow.slice(offset, offset + limit),
          hasMore: offset + limit < inWindow.length
        }
      }
    )
  }
  return database as unknown as Database & typeof database
}

describe('getFitnessTrainingSummary', () => {
  it('scores a ride at FTP for an hour as 100 on its local day', async () => {
    const database = makeDatabase({
      // 00:30 in Ljubljana is still the 8th in UTC.
      loads: [rideLoad('a', '2026-12-09', '00:30')],
      activities: [activity('a', '2026-12-09', 'cycling', 3600, '00:30')]
    })

    const summary = await getFitnessTrainingSummary(database, {
      actorId: 'actor',
      range: '90d',
      timeZone: ZONE,
      now: NOW
    })

    expect(summary.to).toBe('2026-12-10')
    expect(summary.days).toHaveLength(91)
    expect(summary.from).toBe('2026-09-11')
    const day = summary.days.find((entry) => entry.date === '2026-12-09')
    expect(day?.load).toBe(100)
    expect(
      summary.days.find((entry) => entry.date === '2026-12-08')?.load
    ).toBe(0)
    expect(summary.thisWeek).toEqual({ load: 100, seconds: 3600 })
    expect(summary.current).not.toBeNull()
    expect(summary.activitiesWithoutLoad).toBe(0)
    expect(summary.hasThresholds).toBe(true)
    expect(database.getFitnessFileLoads).toHaveBeenCalledWith({
      actorId: 'actor',
      until: instantAtLocalWallTime('2026-12-11', '00:00', ZONE)
    })
  })

  it('scores each activity with the FTP that applied on its day', async () => {
    const database = makeDatabase({
      loads: [rideLoad('old', '2026-11-02'), rideLoad('new', '2026-12-08')],
      history: [
        {
          effectiveFrom: 0,
          functionalThresholdPower: 200,
          maxHeartRate: 186,
          restingHeartRate: null
        },
        {
          effectiveFrom: at('2026-12-01', '00:00'),
          functionalThresholdPower: 250,
          maxHeartRate: 186,
          restingHeartRate: null
        }
      ]
    })

    const summary = await getFitnessTrainingSummary(database, {
      actorId: 'actor',
      range: '90d',
      timeZone: ZONE,
      now: NOW
    })

    // 250 W for an hour is 156.3 at an FTP of 200 and 100 at 250.
    expect(summary.days.find((day) => day.date === '2026-11-02')?.load).toBe(
      156.3
    )
    expect(summary.days.find((day) => day.date === '2026-12-08')?.load).toBe(
      100
    )
  })

  it('counts activities that add no load, and hours by sport per Monday week', async () => {
    const database = makeDatabase({
      loads: [rideLoad('ride', '2026-12-07')],
      activities: [
        activity('ride', '2026-12-07', 'cycling', 5400),
        activity('run', '2026-12-08', 'running', 1800),
        activity('walk', '2026-12-06', 'hiking', 3600),
        { ...activity('gone', '2026-12-09', 'running', 600), statusId: null }
      ]
    })

    const summary = await getFitnessTrainingSummary(database, {
      actorId: 'actor',
      range: '90d',
      timeZone: ZONE,
      now: NOW
    })

    // The run and the hike have no load; the one whose post is gone is not
    // in the load at all, so it is not counted.
    expect(summary.activitiesWithoutLoad).toBe(2)
    expect(summary.weeks[summary.weeks.length - 1]).toEqual({
      weekStart: '2026-12-07',
      seconds: { ride: 5400, run: 2400 }
    })
    expect(summary.weeks[summary.weeks.length - 2]).toEqual({
      weekStart: '2026-11-30',
      seconds: { walk: 3600 }
    })
    expect(summary.weeks[0].weekStart).toBe('2026-09-07')
    expect(summary.thisWeek.seconds).toBe(5400 + 1800 + 600)
  })

  it('keeps each activity on its local day and week, and counts no-load activities in the range only', async () => {
    // Monday 7 December, 00:30 in Ljubljana: still Sunday in UTC.
    const now = instantAtLocalWallTime('2026-12-07', '00:30', ZONE)
    const database = makeDatabase({
      loads: [rideLoad('late', '2026-12-07', '00:15')],
      activities: [
        activity('late', '2026-12-07', 'cycling', 3600, '00:15'),
        // The range starts on Tuesday 8 September. Its first week is a whole
        // Monday week, so the run counts in its hours, but it is before the
        // range, so the no-load note does not count it.
        activity('before', '2026-09-07', 'running', 1800)
      ]
    })

    const summary = await getFitnessTrainingSummary(database, {
      actorId: 'actor',
      range: '90d',
      timeZone: ZONE,
      now
    })

    expect(summary.to).toBe('2026-12-07')
    expect(summary.from).toBe('2026-09-08')
    expect(summary.days[summary.days.length - 1]).toMatchObject({
      date: '2026-12-07'
    })
    expect(summary.days[summary.days.length - 1].load).toBeGreaterThan(0)
    expect(summary.weeks[summary.weeks.length - 1]).toEqual({
      weekStart: '2026-12-07',
      seconds: { ride: 3600 }
    })
    expect(summary.thisWeek.seconds).toBe(3600)
    expect(summary.weeks[0].weekStart).toBe('2026-09-07')
    expect(summary.weeks[0].seconds).toEqual({ run: 1800 })
    expect(summary.activitiesWithoutLoad).toBe(0)
  })

  it('says when nothing can be scored', async () => {
    const database = makeDatabase({
      settings: null,
      loads: [rideLoad('a', '2026-12-08')],
      activities: [activity('a', '2026-12-08', 'cycling', 3600)]
    })

    const summary = await getFitnessTrainingSummary(database, {
      actorId: 'actor',
      range: '6m',
      timeZone: ZONE,
      now: NOW
    })

    expect(summary.hasThresholds).toBe(false)
    expect(summary.current).toBeNull()
    expect(summary.activitiesWithoutLoad).toBe(1)
    expect(summary.days).toHaveLength(182)
  })

  it('reads every page of activities', async () => {
    const activities = Array.from({ length: 250 }, (_, index) =>
      activity(`a${index}`, '2026-12-08', 'running', 60)
    )
    const database = makeDatabase({ activities })

    const summary = await getFitnessTrainingSummary(database, {
      actorId: 'actor',
      range: '90d',
      timeZone: ZONE,
      now: NOW
    })

    expect(summary.activitiesWithoutLoad).toBe(250)
    expect(database.getFitnessActivitiesInWindow).toHaveBeenCalledTimes(3)
  })
})

describe('trainingSportGroup', () => {
  it.each([
    ['cycling', 'ride'],
    ['VirtualRide', 'ride'],
    ['running', 'run'],
    ['trail_run', 'run'],
    ['hiking', 'walk'],
    ['swimming', 'other'],
    [null, 'other']
  ] as const)('puts %s under %s', (type, group) => {
    expect(trainingSportGroup(type)).toBe(group)
  })
})
