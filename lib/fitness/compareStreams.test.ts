import {
  COMPARE_FILE_LETTERS,
  type FitnessCompareStreams,
  MAX_COMPARE_FILES,
  MAX_COMPARE_OFFSET_SECONDS,
  buildCompareTimeline,
  estimateSyncOffset,
  getAvailableAxes,
  getBestPower,
  getCompareRecordingsHref,
  getDefaultAxis,
  getLapAverages,
  getLapStarts,
  getNormalizedPower,
  getSamplePositions,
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

describe('getCompareRecordingsHref', () => {
  const done = (id: string) => ({ id, processingStatus: 'completed' })

  it('links the activity’s Compare page, the recording on screen first', () => {
    expect(
      getCompareRecordingsHref('/@me/ride', [done('a'), done('b')], 'b')
    ).toBe('/@me/ride/compare?files=b,a')
  })

  it('is null until two recordings are processed', () => {
    expect(getCompareRecordingsHref('/@me/ride', [done('a')], 'a')).toBeNull()
    expect(
      getCompareRecordingsHref(
        '/@me/ride',
        [done('a'), { id: 'b', processingStatus: 'processing' }],
        'a'
      )
    ).toBeNull()
  })

  it('names at most four, leaving out the unprocessed', () => {
    const files = [
      done('a'),
      { id: 'p', processingStatus: 'failed' },
      done('b'),
      done('c'),
      done('d'),
      done('e')
    ]
    expect(getCompareRecordingsHref('/@me/ride', files, 'p')).toBe(
      '/@me/ride/compare?files=a,b,c,d'
    )
    expect(MAX_COMPARE_FILES).toBe(4)
  })
})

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
    expect(parseCompareFileIds('1,2,3,4,5')).toEqual(['1', '2', '3', '4'])
    // Every file the page shows needs a letter (and a colour).
    expect(MAX_COMPARE_FILES).toBe(COMPARE_FILE_LETTERS.length)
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
    // A trainer that writes distance 0 throughout has no distance to plot.
    const zeros = makeStreams(100, { distance: () => 0 })
    expect(getAvailableAxes([outdoor, zeros])).not.toContain('distance')
  })

  it('offers From lap only when every file has two or more laps', () => {
    const lap = (startElapsedSeconds: number) => ({
      startElapsedSeconds,
      durationSeconds: 50,
      distanceMeters: 0
    })
    const lapped = { ...makeStreams(100), laps: [lap(0), lap(50)] }
    const unlapped = makeStreams(100)
    expect(getAvailableAxes([lapped, lapped])).toContain('lap')
    expect(getAvailableAxes([lapped, unlapped])).not.toContain('lap')
  })
})

describe('lap starts', () => {
  it('places a lap by its clock time, so a late first sample does not shift it', () => {
    // The first GPS fix came 40 s after Start: the samples count from the fix,
    // the lap's own offset from Start.
    const streams: FitnessCompareStreams = {
      ...makeStreams(600, { start: START + 40_000 }),
      laps: [
        {
          startElapsedSeconds: 300,
          startTimestamp: START + 300_000,
          durationSeconds: 300,
          distanceMeters: 0
        },
        { startElapsedSeconds: 500, durationSeconds: 100, distanceMeters: 0 }
      ]
    }
    expect(getLapStarts(streams)).toEqual([260, 500])
    expect(getSamplePositions(streams, { axis: 'lap', lapIndex: 0 })[260]).toBe(
      0
    )
  })
})

describe('toMovingSeconds', () => {
  it('cuts a long pause down to one typical step', () => {
    expect(toMovingSeconds([0, 1, 2, 300, 301])).toEqual([0, 1, 2, 3, 4])
    // Recorded every 15 s: those are steps, not pauses.
    expect(toMovingSeconds([0, 15, 30, 45, 600, 615])).toEqual([
      0, 15, 30, 45, 60, 75
    ])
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

  it('joins only gaps no longer than the bridge, however wide the bins', () => {
    // Bins of 20 s, wider than the 12 s bridge: one empty bin is a real gap.
    const streams = makeStreams(400, {
      power: (second) => (second >= 200 && second < 220 ? null : 200)
    })
    const timeline = buildCompareTimeline([streams], {
      axis: 'start',
      maxBins: 20
    })
    expect(timeline.series.power[0].values).toContain(null)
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
    expect(
      estimateSyncOffset(baseline, other, {
        axis: 'clock',
        referenceStart: START
      })
    ).toBe(7)
    expect(estimateSyncOffset(baseline, other, { axis: 'start' })).toBe(11)
    expect(estimateSyncOffset(baseline, other, { axis: 'distance' })).toBeNull()
  })

  it('searches the moving time the From start axis draws, pauses cut short', () => {
    const baseline = makeStreams(1_800, { power: workout })
    // The same ride 5 s later, with a 200 s stop in the recording at 300 s.
    const elapsedSeconds = [
      ...Array.from({ length: 300 }, (_, index) => index),
      ...Array.from({ length: 1_300 }, (_, index) => 500 + index)
    ]
    const other: FitnessCompareStreams = {
      totalDurationSeconds: 1_799,
      startTimestamp: START,
      elapsedSeconds,
      power: elapsedSeconds.map((seconds) =>
        workout((seconds < 300 ? seconds : seconds - 200) - 5)
      )
    }
    const offset = estimateSyncOffset(baseline, other, { axis: 'start' })
    expect(offset).toBe(-5)
    // With that offset the chart puts the same effort at the same place.
    const positions = getSamplePositions(other, {
      axis: 'start',
      offsetSeconds: offset ?? 0
    })
    expect(positions[elapsedSeconds.indexOf(1_000)]).toBe(795)
    expect(baseline.power?.[795]).toBe(
      other.power?.[elapsedSeconds.indexOf(1_000)]
    )
  })

  it('searches from the chosen lap on the lap axis, not from the starts', () => {
    const lap = (startElapsedSeconds: number) => ({
      startElapsedSeconds,
      durationSeconds: 600,
      distanceMeters: 0
    })
    const baseline = {
      ...makeStreams(1_500, { power: workout }),
      laps: [lap(0), lap(600)]
    }
    // Lap 2 starts 30 s later in this file, and the effort is 30 s later too:
    // the lap axis already lines them up.
    const other = {
      ...makeStreams(1_500, { power: (second) => workout(second - 30) }),
      laps: [lap(0), lap(630)]
    }
    expect(
      estimateSyncOffset(baseline, other, { axis: 'lap', lapIndex: 1 })
    ).toBe(0)
  })

  it('gives up without a shared signal', () => {
    const baseline = makeStreams(900, { power: workout })
    const flat = makeStreams(900, { power: () => 200 })
    expect(estimateSyncOffset(baseline, flat, { axis: 'start' })).toBeNull()
    const heartOnly = makeStreams(900, { heartRate: () => 140 })
    expect(
      estimateSyncOffset(baseline, heartOnly, { axis: 'start' })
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
    expect(best[60]).toBe(Math.round((5 * 900 + 55 * 200) / 60))
    expect(best[1200]).toBeUndefined()
    expect(getBestPower(makeStreams(400))).toEqual({})
  })

  it('leaves no empty seconds when samples are a fraction over a second apart', () => {
    const elapsedSeconds = Array.from(
      { length: 400 },
      (_, index) => index * 1.02
    )
    const streams: FitnessCompareStreams = {
      totalDurationSeconds: elapsedSeconds[399],
      elapsedSeconds,
      power: elapsedSeconds.map(() => 300)
    }
    expect(getBestPower(streams, [5, 60, 300])).toEqual({
      5: 300,
      60: 300,
      300: 300
    })
  })
})

describe('getLapAverages', () => {
  it('uses the file’s lap figures, else the samples inside the lap', () => {
    const streams: FitnessCompareStreams = {
      ...makeStreams(200, {
        power: (second) => (second < 60 ? 150 : second < 100 ? 50 : 250),
        heartRate: () => 140
      }),
      laps: [
        // A TCX duration leaves out a pause: the lap still runs to the next.
        {
          startElapsedSeconds: 0,
          durationSeconds: 60,
          distanceMeters: 0
        },
        { startElapsedSeconds: 100, durationSeconds: 100, distanceMeters: 0 },
        {
          startElapsedSeconds: 150,
          durationSeconds: 50,
          distanceMeters: 0,
          avgPower: 180
        }
      ]
    }
    expect(getLapAverages(streams, 0)).toEqual({
      avgPower: 110,
      avgHeartRate: 140
    })
    expect(getLapAverages(streams, 1)).toEqual({
      avgPower: 250,
      avgHeartRate: 140
    })
    expect(getLapAverages(streams, 2)?.avgPower).toBe(180)
    expect(getLapAverages(streams, 3)).toBeNull()
  })
})
