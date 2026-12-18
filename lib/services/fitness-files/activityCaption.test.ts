import {
  buildActivitySummary,
  buildRideRouteMapAltText
} from '@/lib/services/fitness-files/activityCaption'
import type { FitnessActivityData } from '@/lib/services/fitness-files/activityData'

const ride = (overrides: Partial<FitnessActivityData> = {}) =>
  ({
    coordinates: [],
    trackPoints: [],
    totalDistanceMeters: 62400,
    totalDurationSeconds: 7500,
    movingTimeSeconds: 7200,
    elevationGainMeters: 540.4,
    activityType: 'ride',
    rawActivityType: 'cycling',
    avgPower: 211.6,
    avgHeartRate: 142.2,
    ...overrides
  }) as FitnessActivityData

describe('buildActivitySummary', () => {
  it('adds the climbing to a ride', () => {
    expect(buildActivitySummary(ride())).toBe(
      '🚴 Cycling — 62.4 km in 2:05:00 hr · 540 m climbing'
    )
  })

  it('adds speed, power and heart rate only when the owner turned them on', () => {
    expect(buildActivitySummary(ride(), { captionAverages: true })).toBe(
      '🚴 Cycling — 62.4 km in 2:05:00 hr · 540 m climbing · 31.2 km/h · 212 W · 142 bpm'
    )
  })

  it('leaves out the averages a ride did not record', () => {
    expect(
      buildActivitySummary(
        ride({ avgPower: undefined, avgHeartRate: undefined }),
        { captionAverages: true }
      )
    ).toBe('🚴 Cycling — 62.4 km in 2:05:00 hr · 540 m climbing · 31.2 km/h')
  })

  it('leaves out climbing under a metre', () => {
    expect(buildActivitySummary(ride({ elevationGainMeters: 0.4 }))).toBe(
      '🚴 Cycling — 62.4 km in 2:05:00 hr'
    )
  })

  it('keeps a run caption as it was, switch or not', () => {
    const run = ride({
      activityType: 'run',
      rawActivityType: 'running',
      totalDistanceMeters: 5200,
      totalDurationSeconds: 1695
    })
    expect(buildActivitySummary(run, { captionAverages: true })).toBe(
      '🏃 Running — 5.20 km in 28:15 min'
    )
  })

  it('captions an activity with no figures by its sport alone', () => {
    expect(
      buildActivitySummary(
        ride({
          totalDistanceMeters: 0,
          totalDurationSeconds: 0,
          elevationGainMeters: undefined
        })
      )
    ).toBe('🚴 Cycling')
  })
})

describe('buildRideRouteMapAltText', () => {
  it('names the distance and climbing of a ride, never a place', () => {
    expect(buildRideRouteMapAltText(ride())).toBe(
      'Route map of a 62.4 km ride with 540 m of climbing'
    )
    expect(
      buildRideRouteMapAltText(ride({ elevationGainMeters: undefined }))
    ).toBe('Route map of a 62.4 km ride')
  })

  it('writes nothing for other sports', () => {
    expect(
      buildRideRouteMapAltText(
        ride({ activityType: 'run', rawActivityType: 'running' })
      )
    ).toBeNull()
  })
})
