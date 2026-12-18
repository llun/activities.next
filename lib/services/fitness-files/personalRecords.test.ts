import type {
  FitnessActivityTotals,
  FitnessPersonalRecord
} from '@/lib/database/domains/fitnessBestEffort/types'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { StatusNote, StatusType } from '@/lib/types/domain/status'

import {
  getFitnessRecords,
  getPersonalRecordDurations,
  getRecordsRangeEnd,
  getRecordsRangeStart,
  monotonePowerCurve
} from './personalRecords'

const OTHER_ACTOR_ID = 'https://llun.test/users/other'
const STATUS_ID = `${ACTOR1_ID}/statuses/ride`

const note = (overrides: Partial<StatusNote> = {}): StatusNote =>
  ({
    id: STATUS_ID,
    publicId: '0190d8a6-7a3e-7cc1-8f2a-00000000000b',
    actorId: ACTOR1_ID,
    actor: {
      id: ACTOR1_ID,
      username: 'test1',
      domain: 'llun.test',
      followersUrl: `${ACTOR1_ID}/followers`,
      inboxUrl: `${ACTOR1_ID}/inbox`,
      sharedInboxUrl: 'https://llun.test/inbox',
      followingCount: 0,
      followersCount: 0,
      statusCount: 0,
      lastStatusAt: null,
      createdAt: 1000
    },
    to: [],
    cc: [],
    edits: [],
    isLocalActor: true,
    createdAt: 1000,
    updatedAt: 1000,
    type: StatusType.enum.Note,
    url: STATUS_ID,
    text: '<p>Hill repeats</p>',
    summary: null,
    reply: '',
    replies: [],
    actorAnnounceStatusId: null,
    isActorLiked: false,
    isActorBookmarked: false,
    totalLikes: 0,
    totalShares: 0,
    attachments: [],
    tags: [],
    ...overrides
  }) as StatusNote

const record = (
  overrides: Partial<FitnessPersonalRecord> = {}
): FitnessPersonalRecord => ({
  fitnessFileId: 'file-1',
  kind: 'power',
  key: 5,
  value: 950,
  statusId: STATUS_ID,
  activityDate: Date.UTC(2026, 5, 1),
  activityType: 'ride',
  description: null,
  fileName: 'ride.fit',
  ...overrides
})

describe('getRecordsRangeStart', () => {
  const now = Date.UTC(2026, 10, 5, 12)

  it('starts all time nowhere, a year on 1 January, 90 days back', () => {
    expect(getRecordsRangeStart('all', now)).toBeNull()
    expect(getRecordsRangeStart('year', now)).toBe(Date.UTC(2026, 0, 1))
    expect(getRecordsRangeStart('90d', now)).toBe(now - 90 * 86_400_000)
  })

  it('bounds a calendar year by its 1 January and the next', () => {
    expect(getRecordsRangeStart('2024', now)).toBe(Date.UTC(2024, 0, 1))
    expect(getRecordsRangeEnd('2024')).toBe(Date.UTC(2025, 0, 1))
    expect(getRecordsRangeEnd('all')).toBeNull()
    expect(getRecordsRangeEnd('90d')).toBeNull()
  })

  it('reads the years in the viewer’s zone', () => {
    // 1 January 2026 begins at 11:00 UTC on 31 December in Auckland (NZDT,
    // UTC+13) and at 06:00 UTC in Chicago (CST, UTC-6).
    expect(getRecordsRangeStart('2026', now, 'Pacific/Auckland')).toBe(
      Date.UTC(2025, 11, 31, 11)
    )
    expect(getRecordsRangeEnd('2025', 'Pacific/Auckland')).toBe(
      Date.UTC(2025, 11, 31, 11)
    )
    expect(getRecordsRangeStart('2026', now, 'America/Chicago')).toBe(
      Date.UTC(2026, 0, 1, 6)
    )
    // 31 December 2026, 20:00 UTC is already 2027 in Auckland.
    expect(
      getRecordsRangeStart(
        'year',
        Date.UTC(2026, 11, 31, 20),
        'Pacific/Auckland'
      )
    ).toBe(Date.UTC(2026, 11, 31, 11))
  })
})

describe('monotonePowerCurve', () => {
  it('carries a longer best down so the curve never rises with duration', () => {
    // An older file stored only 60 s (500 W); a newer one stored 45 s and 90 s.
    expect(
      monotonePowerCurve([
        { seconds: 90, watts: 300 },
        { seconds: 45, watts: 350 },
        { seconds: 60, watts: 500 }
      ])
    ).toEqual([
      { seconds: 45, watts: 500 },
      { seconds: 60, watts: 500 },
      { seconds: 90, watts: 300 }
    ])
    expect(monotonePowerCurve([])).toEqual([])
  })
})

const totals = (
  overrides: Partial<FitnessActivityTotals> = {}
): FitnessActivityTotals => ({
  fitnessFileId: 'file-1',
  statusId: STATUS_ID,
  activityType: 'cycling',
  activityDate: Date.UTC(2026, 5, 1),
  totalDistanceMeters: 50_000,
  elevationGainMeters: 400,
  ...overrides
})

describe('getFitnessRecords', () => {
  const database = {
    getFitnessPersonalRecords: vi.fn(),
    getFitnessPowerCurve: vi.fn(),
    getFitnessActivityTotals: vi.fn(),
    getFitnessSettings: vi.fn(),
    getStatusesByIds: vi.fn(),
    getFitnessFile: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
    database.getFitnessPowerCurve.mockResolvedValue([])
    database.getFitnessActivityTotals.mockResolvedValue([])
    database.getFitnessSettings.mockResolvedValue(null)
    database.getFitnessFile.mockResolvedValue(null)
  })

  it('lists every key with its activity, and nulls where nothing holds one', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([
      record(),
      record({ kind: 'distance', key: 5000, value: 1234.5 })
    ])
    database.getStatusesByIds.mockResolvedValue([note()])
    const now = Date.UTC(2026, 10, 5)

    const records = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: 'year',
      now
    })

    expect(database.getFitnessPersonalRecords).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      since: Date.UTC(2026, 0, 1),
      until: null
    })
    expect(records.range).toBe('year')
    expect(records.power.map((entry) => entry.key)).toEqual([
      5, 60, 300, 1200, 3600
    ])
    expect(records.power[0]).toEqual({
      key: 5,
      value: 950,
      activity: {
        statusId: STATUS_ID,
        statusPath: '/@test1@llun.test/0190d8a6-7a3e-7cc1-8f2a-00000000000b',
        title: 'Hill repeats',
        activityDate: Date.UTC(2026, 5, 1)
      }
    })
    expect(records.power[1]).toEqual({ key: 60, value: null, activity: null })
    expect(records.distance.map((entry) => entry.value)).toEqual([
      null,
      1234.5,
      null,
      null,
      null
    ])
  })

  it('never links a post that is not the actor’s own', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([record()])
    database.getStatusesByIds.mockResolvedValue([
      note({ actorId: OTHER_ACTOR_ID })
    ])

    const records = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: 'all'
    })

    expect(database.getFitnessPersonalRecords).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      since: null,
      until: null
    })
    expect(records.power[0]).toEqual({ key: 5, value: null, activity: null })
  })

  it('reads a calendar year, its curve beside the all-time one, and an FTP from its 20 minutes', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([
      record({ key: 1200, value: 244, activityDate: Date.UTC(2025, 8, 3) }),
      record({ kind: 'ride', key: 40000, value: 4360 })
    ])
    database.getFitnessPowerCurve.mockImplementation(async ({ since }) =>
      since === undefined
        ? [
            { seconds: 1, watts: 900 },
            { seconds: 1200, watts: 260 }
          ]
        : [
            { seconds: 1, watts: 850 },
            { seconds: 1200, watts: 244 }
          ]
    )
    database.getFitnessSettings.mockResolvedValue({
      functionalThresholdPower: 220,
      maxHeartRate: 185,
      restingHeartRate: null
    })
    database.getStatusesByIds.mockResolvedValue([note()])

    const records = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: '2025',
      now: Date.UTC(2026, 10, 5)
    })

    expect(database.getFitnessPowerCurve).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      since: Date.UTC(2025, 0, 1),
      until: Date.UTC(2026, 0, 1)
    })
    expect(database.getFitnessPowerCurve).toHaveBeenCalledWith({
      actorId: ACTOR1_ID
    })
    expect(records.powerCurve).toEqual([
      { seconds: 1, watts: 850 },
      { seconds: 1200, watts: 244 }
    ])
    expect(records.allTimePowerCurve[0]).toEqual({ seconds: 1, watts: 900 })
    // 95% of 244 W.
    expect(records.ftpEstimate?.watts).toBe(232)
    expect(records.ftpEstimate?.twentyMinutes.value).toBe(244)
    expect(records.zones).toEqual({
      functionalThresholdPower: 220,
      maxHeartRate: 185,
      restingHeartRate: null
    })
    expect(records.rideDistance.map((entry) => entry.value)).toEqual([
      4360,
      null
    ])
  })

  it('takes the longest ride and the most climbing from rides in the range only', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([])
    database.getFitnessActivityTotals.mockResolvedValue([
      totals({ fitnessFileId: 'ride-a', totalDistanceMeters: 80_000 }),
      totals({
        fitnessFileId: 'ride-b',
        totalDistanceMeters: 60_000,
        elevationGainMeters: 1500
      }),
      // A longer run, and a longer ride in another year, never count.
      totals({
        fitnessFileId: 'run',
        activityType: 'running',
        totalDistanceMeters: 90_000,
        elevationGainMeters: 3000
      }),
      totals({
        fitnessFileId: 'old-ride',
        activityDate: Date.UTC(2024, 3, 1),
        totalDistanceMeters: 200_000
      })
    ])
    database.getStatusesByIds.mockResolvedValue([note()])

    const records = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: '2026',
      now: Date.UTC(2026, 10, 5)
    })

    expect(records.rideLongest.value).toBe(80_000)
    expect(records.rideLongest.activity?.statusId).toBe(STATUS_ID)
    expect(records.rideClimbing.value).toBe(1500)
    expect(records.years).toEqual([2026, 2024])
    expect(records.ftpEstimate).toBeNull()
    // Only the two winners' names are read, one file each.
    expect(database.getFitnessFile.mock.calls).toEqual([
      [{ id: 'ride-a' }],
      [{ id: 'ride-b' }]
    ])
  })

  it('titles a ride best from its file when the post has no text', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([])
    database.getFitnessActivityTotals.mockResolvedValue([
      totals({ fitnessFileId: 'ride-a', totalDistanceMeters: 80_000 })
    ])
    database.getStatusesByIds.mockResolvedValue([note({ text: '' })])
    database.getFitnessFile.mockResolvedValue({
      id: 'ride-a',
      fileName: 'ride.fit',
      description: 'Lake loop'
    })

    const records = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: 'all'
    })

    expect(records.rideLongest.activity?.title).toBe('Lake loop')
    expect(records.rideClimbing.activity?.title).toBe('Lake loop')
    expect(database.getFitnessFile).toHaveBeenCalledTimes(1)
  })

  it('titles a ride best from its file name, and reads a ride that holds both bests once', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([])
    database.getFitnessActivityTotals.mockResolvedValue([
      totals({
        fitnessFileId: 'ride-a',
        totalDistanceMeters: 80_000,
        elevationGainMeters: 1800
      })
    ])
    database.getStatusesByIds.mockResolvedValue([note({ text: '' })])
    database.getFitnessFile.mockResolvedValue({
      id: 'ride-a',
      fileName: 'Evening loop.fit',
      description: null
    })

    const records = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: 'all'
    })

    expect(records.rideLongest.activity?.title).toContain('Evening loop')
    expect(records.rideClimbing.activity?.title).toContain('Evening loop')
    expect(database.getFitnessFile).toHaveBeenCalledTimes(1)
  })

  it('still names a ride best whose file went missing after the totals were read', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([])
    database.getFitnessActivityTotals.mockResolvedValue([
      totals({ fitnessFileId: 'ride-a', totalDistanceMeters: 80_000 })
    ])
    database.getStatusesByIds.mockResolvedValue([note({ text: '' })])

    const records = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: 'all'
    })

    expect(records.rideLongest.value).toBe(80_000)
    expect(records.rideLongest.activity?.title).not.toBe('')
  })

  it('never lets the season or all-time curve rise with duration', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([])
    database.getStatusesByIds.mockResolvedValue([])
    database.getFitnessPowerCurve.mockResolvedValue([
      { seconds: 45, watts: 350 },
      { seconds: 60, watts: 500 }
    ])

    const records = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: '2026'
    })

    expect(records.powerCurve).toEqual([
      { seconds: 45, watts: 500 },
      { seconds: 60, watts: 500 }
    ])
    expect(records.allTimePowerCurve).toEqual(records.powerCurve)
  })

  it('bounds the seasons and lists the years in the viewer’s zone', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([])
    database.getStatusesByIds.mockResolvedValue([note()])
    // 31 December 2025, 12:00 UTC is 1 January 2026 in Auckland.
    const newYearRide = Date.UTC(2025, 11, 31, 12)
    database.getFitnessActivityTotals.mockResolvedValue([
      totals({ fitnessFileId: 'ride-a', activityDate: newYearRide })
    ])

    const auckland = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: '2026',
      timeZone: 'Pacific/Auckland'
    })
    expect(auckland.years).toEqual([2026])
    expect(auckland.rideLongest.value).toBe(50_000)
    expect(database.getFitnessPowerCurve).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      since: Date.UTC(2025, 11, 31, 11),
      until: Date.UTC(2026, 11, 31, 11)
    })

    const utc = await getFitnessRecords(database, {
      actorId: ACTOR1_ID,
      range: '2026'
    })
    expect(utc.years).toEqual([2025])
    expect(utc.rideLongest.value).toBeNull()
  })
})

describe('getPersonalRecordDurations', () => {
  const database = {
    getFitnessPersonalRecords: vi.fn(),
    getFitnessBestEfforts: vi.fn()
  }

  it('marks the durations where the file equals the all-time best', async () => {
    database.getFitnessPersonalRecords.mockResolvedValue([
      record({ key: 5, value: 950 }),
      record({ key: 60, value: 500, fitnessFileId: 'file-old' }),
      record({ kind: 'distance', key: 1000, value: 200 })
    ])
    database.getFitnessBestEfforts.mockResolvedValue([
      { fitnessFileId: 'file-1', kind: 'power', key: 5, value: 950 },
      { fitnessFileId: 'file-1', kind: 'power', key: 60, value: 480 },
      { fitnessFileId: 'file-2', kind: 'power', key: 60, value: 500 },
      { fitnessFileId: 'file-1', kind: 'distance', key: 1000, value: 200 }
    ])

    expect(
      await getPersonalRecordDurations(database, {
        actorId: ACTOR1_ID,
        fitnessFileIds: ['file-1', 'file-2']
      })
    ).toEqual({ 'file-1': [5], 'file-2': [60] })
    expect(database.getFitnessPersonalRecords).toHaveBeenCalledWith({
      actorId: ACTOR1_ID
    })
  })

  it('reads nothing for a post without files', async () => {
    database.getFitnessPersonalRecords.mockClear()
    expect(
      await getPersonalRecordDurations(database, {
        actorId: ACTOR1_ID,
        fitnessFileIds: []
      })
    ).toEqual({})
    expect(database.getFitnessPersonalRecords).not.toHaveBeenCalled()
  })
})
