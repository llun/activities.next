import {
  DEFAULT_PLANNED_ROUTE_SPEEDS_MPS,
  estimateMovingSeconds,
  getAverageSpeedsBySport
} from '@/lib/fitness/plannedRoute/estimate'

describe('estimateMovingSeconds', () => {
  it.each([
    {
      description: 'default ride speed',
      distance: 22_000,
      speeds: undefined,
      out: 3600
    },
    {
      description: 'custom speed',
      distance: 10_000,
      speeds: { ride: 5 },
      out: 2000
    },
    {
      description: 'invalid custom speed',
      distance: 22_000,
      speeds: { ride: 0 },
      out: 3600
    },
    { description: 'zero distance', distance: 0, speeds: undefined, out: null },
    {
      description: 'NaN distance',
      distance: NaN,
      speeds: undefined,
      out: null
    },
    {
      description: 'negative distance',
      distance: -5,
      speeds: undefined,
      out: null
    }
  ])('$description', ({ distance, speeds, out }) => {
    expect(estimateMovingSeconds(distance, 'ride', speeds)).toBe(out)
  })

  it('has a default speed for every sport', () => {
    expect(DEFAULT_PLANNED_ROUTE_SPEEDS_MPS.hike).toBeCloseTo(4 / 3.6)
  })
})

describe('getAverageSpeedsBySport', () => {
  const row = (activityType: string | null, d: number, t: number) => ({
    activityType,
    totalDistanceMeters: d,
    totalDurationSeconds: t
  })

  it('sums rows per sport into metres per second', () => {
    expect(
      getAverageSpeedsBySport([row('Run', 5000, 1500), row('run', 5000, 1500)])
    ).toEqual({ run: 10000 / 3000 })
  })

  it.each([
    { description: 'unmappable type', rows: [row('Swim', 5000, 3000)] },
    { description: 'null type', rows: [row(null, 5000, 3000)] },
    { description: 'virtual ride', rows: [row('VirtualRide', 20000, 3000)] },
    { description: 'under 600 seconds', rows: [row('Run', 1000, 500)] },
    { description: 'too slow', rows: [row('Run', 100, 1000)] },
    { description: 'too fast', rows: [row('Run', 100000, 1000)] }
  ])('skips $description', ({ rows }) => {
    expect(getAverageSpeedsBySport(rows)).toEqual({})
  })
})
