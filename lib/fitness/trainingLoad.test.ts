import {
  type DatedTrainingThresholds,
  computeHeartRateHistogram,
  computeNormalizedPower,
  computeTrainingLoad,
  computeTrainingLoadInputs,
  computeTrainingTrend,
  heartRateTrainingLoad,
  powerTrainingLoad,
  thresholdsAt
} from './trainingLoad'

const repeat = (value: number, count: number) =>
  Array.from({ length: count }, () => value)

describe('computeNormalizedPower', () => {
  it('equals the power of a steady effort', () => {
    expect(computeNormalizedPower(repeat(250, 3600), 1)).toBe(250)
  })

  it('weights surges above the average', () => {
    // Alternating 5-minute blocks of 100 W and 300 W average 200 W.
    const blocks = Array.from({ length: 12 }, (_, index) =>
      repeat(index % 2 === 0 ? 100 : 300, 300)
    ).flat()
    const normalized = computeNormalizedPower(blocks, 1)!
    expect(normalized).toBeGreaterThan(200)
    expect(normalized).toBeLessThan(300)
  })

  it('reads a sparse series by its sample spacing', () => {
    // One value every 2 s: a 30 s window is 15 values.
    expect(computeNormalizedPower(repeat(200, 15), 2)).toBe(200)
    expect(computeNormalizedPower(repeat(200, 14), 2)).toBeNull()
  })

  it('has none for a series shorter than one window', () => {
    expect(computeNormalizedPower(repeat(300, 29), 1)).toBeNull()
  })

  it('counts negative and non-finite readings as zero', () => {
    expect(computeNormalizedPower([...repeat(-5, 30)], 1)).toBe(0)
    expect(computeNormalizedPower(repeat(Number.NaN, 30), 1)).toBe(0)
  })
})

describe('computeHeartRateHistogram', () => {
  it('adds up seconds per whole bpm and leaves out dropouts', () => {
    expect(computeHeartRateHistogram([140, 140.4, 0, 141, 139.6], 2)).toEqual([
      [140, 6],
      [141, 2]
    ])
  })

  it('has none without a reading', () => {
    expect(computeHeartRateHistogram([0, 0], 1)).toBeNull()
  })
})

describe('computeTrainingLoadInputs', () => {
  it('keeps the seconds each series covers', () => {
    expect(
      computeTrainingLoadInputs({
        power: repeat(200, 600),
        powerSampleSeconds: 1,
        heartRate: repeat(150, 300),
        heartRateSampleSeconds: 2
      })
    ).toEqual({
      powerSeconds: 600,
      normalizedPower: 200,
      heartRateSeconds: 600,
      heartRateHistogram: [[150, 600]]
    })
  })

  it('keeps no power from a series of zeros, leaving heart rate to score it', () => {
    expect(
      computeTrainingLoadInputs({
        power: repeat(0, 600),
        powerSampleSeconds: 1,
        heartRate: repeat(150, 600),
        heartRateSampleSeconds: 1
      })
    ).toEqual({
      powerSeconds: null,
      normalizedPower: null,
      heartRateSeconds: 600,
      heartRateHistogram: [[150, 600]]
    })
  })

  it('has nothing without series', () => {
    expect(
      computeTrainingLoadInputs({
        power: [],
        powerSampleSeconds: 1,
        heartRate: null,
        heartRateSampleSeconds: 1
      })
    ).toEqual({
      powerSeconds: null,
      normalizedPower: null,
      heartRateSeconds: null,
      heartRateHistogram: null
    })
  })
})

describe('powerTrainingLoad', () => {
  it.each([
    [3600, 250, 250, 100],
    [3600, 200, 250, 64],
    [1800, 250, 250, 50]
  ])(
    '%s s at %s W NP with %s W FTP scores %s',
    (seconds, normalizedPower, functionalThresholdPower, expected) => {
      expect(
        powerTrainingLoad({
          seconds,
          normalizedPower,
          functionalThresholdPower
        })
      ).toBeCloseTo(expected, 5)
    }
  )
})

describe('heartRateTrainingLoad', () => {
  it('scores an hour at the threshold reserve as 100', () => {
    // Rest 50, max 190: 85 % of the 140 bpm reserve is 169 bpm.
    expect(
      heartRateTrainingLoad({
        histogram: [[169, 3600]],
        maxHeartRate: 190,
        restingHeartRate: 50
      })
    ).toBeCloseTo(100, 5)
  })

  it('adds nothing at or below resting and caps at max', () => {
    expect(
      heartRateTrainingLoad({
        histogram: [[45, 3600]],
        maxHeartRate: 190,
        restingHeartRate: 50
      })
    ).toBe(0)
    expect(
      heartRateTrainingLoad({
        histogram: [[210, 600]],
        maxHeartRate: 190,
        restingHeartRate: 50
      })
    ).toBeCloseTo(
      heartRateTrainingLoad({
        histogram: [[190, 600]],
        maxHeartRate: 190,
        restingHeartRate: 50
      }),
      5
    )
  })
})

describe('computeTrainingLoad', () => {
  const inputs = {
    powerSeconds: 3600,
    normalizedPower: 250,
    heartRateSeconds: 3600,
    heartRateHistogram: [[169, 3600]] as Array<[number, number]>
  }

  const thresholds = {
    functionalThresholdPower: 250,
    maxHeartRate: 190,
    restingHeartRate: 50
  }

  it('prefers power on a ride when there is an FTP', () => {
    expect(computeTrainingLoad(inputs, thresholds, 'ride')).toEqual({
      load: 100,
      source: 'power',
      intensityFactor: 1
    })
    // Stored types are free-form text from the source file, so a raw
    // spelling counts as the ride it names.
    for (const activityType of ['gravel_ride', 'Biking', 'VirtualRide']) {
      expect(
        computeTrainingLoad(inputs, thresholds, activityType)?.source
      ).toBe('power')
    }
  })

  it('scores every other sport, or an unknown one, by heart rate', () => {
    // Running power far above a cycling FTP would score as an all-out ride.
    for (const activityType of ['run', 'trail_run', 'walk', null]) {
      expect(computeTrainingLoad(inputs, thresholds, activityType)).toEqual({
        load: 100,
        source: 'heart_rate',
        intensityFactor: null
      })
    }
  })

  it('falls back to heart rate without an FTP', () => {
    expect(
      computeTrainingLoad(
        inputs,
        {
          functionalThresholdPower: null,
          maxHeartRate: 190,
          restingHeartRate: 50
        },
        'ride'
      )
    ).toEqual({ load: 100, source: 'heart_rate', intensityFactor: null })
  })

  it('assumes a resting heart rate of 60 when only the max is set', () => {
    const load = computeTrainingLoad(
      { ...inputs, normalizedPower: null, powerSeconds: null },
      {
        functionalThresholdPower: 250,
        maxHeartRate: 190,
        restingHeartRate: null
      },
      'ride'
    )
    expect(load?.source).toBe('heart_rate')
    expect(load?.load).toBeCloseTo(
      heartRateTrainingLoad({
        histogram: inputs.heartRateHistogram,
        maxHeartRate: 190,
        restingHeartRate: 60
      }),
      1
    )
  })

  it('has none without thresholds that fit the data', () => {
    expect(
      computeTrainingLoad(
        inputs,
        {
          functionalThresholdPower: null,
          maxHeartRate: null,
          restingHeartRate: 50
        },
        'ride'
      )
    ).toBeNull()
    expect(computeTrainingLoad(inputs, null, 'ride')).toBeNull()
  })
})

describe('thresholdsAt', () => {
  const entry = (
    effectiveFrom: number,
    functionalThresholdPower: number
  ): DatedTrainingThresholds => ({
    effectiveFrom,
    functionalThresholdPower,
    maxHeartRate: 190,
    restingHeartRate: 50
  })
  const history = [entry(1000, 240), entry(2000, 260), entry(3000, 280)]
  const current = {
    functionalThresholdPower: 300,
    maxHeartRate: 190,
    restingHeartRate: 50
  }

  it.each([
    [500, 240],
    [1000, 240],
    [2500, 260],
    [3000, 280],
    [9000, 280]
  ])('at %s uses %s W', (date, expected) => {
    expect(thresholdsAt(history, date, current)?.functionalThresholdPower).toBe(
      expected
    )
  })

  it('uses the current settings without a history', () => {
    expect(thresholdsAt([], 500, current)).toEqual(current)
    expect(thresholdsAt([], 500, null)).toBeNull()
  })
})

describe('computeTrainingTrend', () => {
  it('grows fitness slowly and fatigue quickly, and form is yesterday’s balance', () => {
    const days = computeTrainingTrend(
      [
        { date: '2026-01-01', load: 100 },
        { date: '2026-01-02', load: 100 }
      ],
      { from: '2026-01-01', to: '2026-01-03' }
    )
    expect(days.map((day) => day.date)).toEqual([
      '2026-01-01',
      '2026-01-02',
      '2026-01-03'
    ])
    expect(days[0].form).toBe(0)
    expect(days[0].fitness).toBeCloseTo(100 * (1 - Math.exp(-1 / 42)), 1)
    expect(days[0].fatigue).toBeCloseTo(100 * (1 - Math.exp(-1 / 7)), 1)
    expect(days[1].form).toBeCloseTo(days[0].fitness - days[0].fatigue, 0)
    expect(days[2].load).toBe(0)
    expect(days[2].fatigue).toBeLessThan(days[1].fatigue)
  })

  it('adds up several activities on a day and warms up on loads before the range', () => {
    const days = computeTrainingTrend(
      [
        { date: '2025-12-01', load: 80 },
        { date: '2026-01-01', load: 40 },
        { date: '2026-01-01', load: 60 }
      ],
      { from: '2026-01-01', to: '2026-01-01' }
    )
    expect(days).toHaveLength(1)
    expect(days[0].load).toBe(100)
    expect(days[0].fitness).toBeGreaterThan(
      100 * (1 - Math.exp(-1 / 42)) - 0.05
    )
    expect(days[0].form).toBeGreaterThan(0)
  })

  it('crosses month ends and is empty for a reversed range', () => {
    expect(
      computeTrainingTrend([], { from: '2026-02-27', to: '2026-03-01' }).map(
        (day) => day.date
      )
    ).toEqual(['2026-02-27', '2026-02-28', '2026-03-01'])
    expect(
      computeTrainingTrend([], { from: '2026-03-01', to: '2026-02-01' })
    ).toEqual([])
  })
})
