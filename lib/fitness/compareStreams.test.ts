import {
  type FitnessCompareStreams,
  MAX_COMPARE_FILES,
  MAX_COMPARE_OFFSET_SECONDS,
  buildCompareTimeline,
  estimateSyncOffset,
  getAvailableAxes,
  getBestPower,
  getDefaultAxis,
  getLapAverages,
  getNormalizedPower,
  isSameSession,
  parseCompareAxis,
  parseCompareFileIds,
  parseCompareOffsets,
  summariseStreams,
  toMovingSeconds
} from '@/lib/fitness/compareStreams'

const START = Date.UTC(2026, 0, 1, 10, 0, 0)

/** One sample a second for `seconds`, power from `power(second)`. */
const makeStreams = (
  seconds: number,
  {
    start = START,
    power,
    heartRate,
    distance
  }: {
    start?: number | null
    power?: (second: number) => number | null
    heartRate?: (second: number) => number | null
    distance?: (second: number) => number
  } = {}
): FitnessCompareStreams => {
  const elapsedSeconds = Array.from({ length: seconds }, (_, index) => index)
  const streams: FitnessCompareStreams = {
    totalDurationSeconds: seconds - 1,
    elapsedSeconds
  }
  if (start !== null) streams.startTimestamp = start
  if (power) streams.power = elapsedSeconds.map(power)
  if (heartRate) streams.heartRate = elapsedSeconds.map(heartRate)
  if (distance) streams.distanceMeters = elapsedSeconds.map(distance)
  return streams
}

/**
 * A ride's power: a seeded random walk, so no stretch repeats and a shift has
 * one right answer.
 */
const RIDE = (() => {
  let seed = 7
  let value = 200
  return Array.from({ length: 2_000 }, () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    value = Math.max(0, Math.min(500, value + ((seed % 41) - 20)))
    return value
  })
})()
const workout = (second: number) => RIDE[second] ?? 0

describe('parseCompareFileIds', () => {
  it('keeps ids in order, drops duplicates and junk, and stops at the cap', () => {
    expect(parseCompareFileIds('a, b,a,,bad id,c/d,e,f,g')).toEqual([
      'a',
      'b',
      'e',
      'f'
    ])
    expect(parseCompareFileIds(['a', 'b,c'])).toEqual(['a', 'b', 'c'])
    expect(parseCompareFileIds(undefined)).toEqual([])
    expect(parseCompareFileIds('1,2,3,4,5').length).toBe(MAX_COMPARE_FILES)
  })
})

describe('parseCompareOffsets', () => {
  it('reads one whole number per file and clamps it', () => {
    expect(parseCompareOffsets('0,4,-3', 3)).toEqual([0, 4, -3])
    expect(parseCompareOffsets('2', 3)).toEqual([2, 0, 0])
    expect(parseCompareOffsets('x,99999', 2)).toEqual([
      0,
      MAX_COMPARE_OFFSET_SECONDS
    ])
    expect(parseCompareOffsets(null, 2)).toEqual([0, 0])
  })
})

describe('parseCompareAxis', () => {
  it('accepts only known axes', () => {
    expect(parseCompareAxis('distance')).toBe('distance')
    expect(parseCompareAxis('bogus')).toBeNull()
    expect(parseCompareAxis(null)).toBeNull()
  })
})

describe('axes', () => {
  it('offers the synced clock only when the recordings overlap', () => {
    const trainer = makeStreams(600, { power: workout })
    const app = makeStreams(600, { start: START + 5_000, power: workout })
    const otherDay = makeStreams(600, {
      start: START + 86_400_000,
      power: workout
    })

    expect(isSameSession([trainer, app])).toBe(true)
    expect(getDefaultAxis([trainer, app])).toBe('clock')
    expect(getAvailableAxes([trainer, app])).toEqual(['clock', 'start'])

    expect(isSameSession([trainer, otherDay])).toBe(false)
    expect(getDefaultAxis([trainer, otherDay])).toBe('start')
  })

  it('offers distance only when every file has it', () => {
    const outdoor = makeStreams(100, { distance: (second) => second * 8 })
    const indoor = makeStreams(100, { power: workout, start: null })
    expect(getAvailableAxes([outdoor, outdoor])).toContain('distance')
    expect(getAvailableAxes([outdoor, indoor])).not.toContain('distance')
  })
})

describe('toMovingSeconds', () => {
  it('cuts a long pause down to one typical step', () => {
    expect(toMovingSeconds([0, 1, 2, 300, 301])).toEqual([0, 1, 2, 3, 4])
  })
})

describe('buildCompareTimeline', () => {
  it('lines up an indoor file and an outdoor file from their starts', () => {
    const indoor = makeStreams(300, { power: () => 200, start: null })
    const outdoor = makeStreams(600, {
      power: () => 250,
      heartRate: () => 140,
      distance: (second) => second * 8
    })
    const timeline = buildCompareTimeline([indoor, outdoor], { axis: 'start' })

    expect(timeline.domain).toEqual([0, 599])
    const [indoorPower, outdoorPower] = timeline.series.power
    expect(indoorPower.values[0]).toBe(200)
    // The shorter file simply ends.
    expect(indoorPower.values[timeline.binCount - 1]).toBeNull()
    expect(outdoorPower.values[timeline.binCount - 1]).toBe(250)
    // A metric the file does not have is a row of nulls.
    expect(timeline.series.heartRate[0].values.every((v) => v === null)).toBe(
      true
    )
  })

  it('places files by clock time and applies offsets', () => {
    const early = makeStreams(120, { power: () => 100 })
    const late = makeStreams(120, { start: START + 60_000, power: () => 300 })
    const timeline = buildCompareTimeline([early, late], { axis: 'clock' })
    expect(timeline.domain).toEqual([0, 179])
    expect(timeline.series.power[1].values[0]).toBeNull()

    const shifted = buildCompareTimeline([early, late], {
      axis: 'clock',
      offsets: [0, -60]
    })
    expect(shifted.domain).toEqual([0, 119])
    expect(shifted.series.power[1].values[0]).toBe(300)
  })

  it('treats 0 bpm as a dropout and keeps a long dropout as a gap', () => {
    const streams = makeStreams(200, {
      heartRate: (second) => (second >= 50 && second < 150 ? 0 : 140)
    })
    const timeline = buildCompareTimeline([streams], { axis: 'start' })
    const values = timeline.series.heartRate[0].values
    expect(values[100]).toBeNull()
    expect(values[10]).toBe(140)
  })

  it('returns an empty timeline when there is nothing to place', () => {
    const timeline = buildCompareTimeline([makeStreams(1)], { axis: 'start' })
    expect(timeline.binCount).toBe(0)
  })
})

describe('estimateSyncOffset', () => {
  it('finds the shift between two recordings of one session', () => {
    const baseline = makeStreams(900, { power: workout })
    // The app's clock says it started 4 s later, but its second 0 is really
    // the baseline's second 11: placed by the clock it is 7 s early.
    const other = makeStreams(800, {
      start: START + 4_000,
      power: (second) => workout(second + 11)
    })
    expect(estimateSyncOffset(baseline, other, { useClock: true })).toBe(7)
    expect(estimateSyncOffset(baseline, other, { useClock: false })).toBe(11)
  })

  it('gives up without a shared signal', () => {
    const baseline = makeStreams(900, { power: workout })
    const flat = makeStreams(900, { power: () => 200 })
    expect(estimateSyncOffset(baseline, flat, { useClock: false })).toBeNull()
    const heartOnly = makeStreams(900, { heartRate: () => 140 })
    expect(
      estimateSyncOffset(baseline, heartOnly, { useClock: false })
    ).toBeNull()
  })
})

describe('summaries', () => {
  it('averages, peaks and counts heart rate dropouts', () => {
    const streams = makeStreams(601, {
      power: () => 200,
      heartRate: (second) => (second < 60 ? null : 150)
    })
    const summary = summariseStreams(streams)
    expect(summary.avgPower).toBe(200)
    expect(summary.maxPower).toBe(200)
    expect(summary.workKj).toBeCloseTo(120, 0)
    expect(summary.normalizedPower).toBeCloseTo(200, 5)
    expect(summary.avgHeartRate).toBe(150)
    expect(summary.heartRateGapSeconds).toBe(60)
    expect(summary.distanceMeters).toBeNull()
  })

  it('rates a variable ride above its average in normalized power', () => {
    const steady = makeStreams(1_200, { power: () => 200 })
    const surges = makeStreams(1_200, {
      power: (second) => (Math.floor(second / 60) % 2 === 0 ? 100 : 300)
    })
    expect(getNormalizedPower(surges)!).toBeGreaterThan(
      getNormalizedPower(steady)!
    )
  })

  it('finds the best power for each duration the file is long enough for', () => {
    const streams = makeStreams(400, {
      power: (second) => (second >= 100 && second < 105 ? 900 : 200)
    })
    const best = getBestPower(streams, [5, 60, 300, 1200])
    expect(best[5]).toBe(900)
    expect(best[60]).toBeCloseTo((5 * 900 + 55 * 200) / 60, 5)
    expect(best[1200]).toBeUndefined()
    expect(getBestPower(makeStreams(400))).toEqual({})
  })
})

describe('getLapAverages', () => {
  it('uses the file’s lap figures, else the samples inside the lap', () => {
    const streams = makeStreams(200, {
      power: (second) => (second < 100 ? 150 : 250),
      heartRate: () => 140
    })
    expect(
      getLapAverages(streams, {
        startElapsedSeconds: 100,
        durationSeconds: 100,
        distanceMeters: 0
      })
    ).toEqual({ avgPower: 250, avgHeartRate: 140 })
    expect(
      getLapAverages(streams, {
        startElapsedSeconds: 0,
        durationSeconds: 100,
        distanceMeters: 0,
        avgPower: 180
      }).avgPower
    ).toBe(180)
  })
})
