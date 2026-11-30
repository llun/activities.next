import {
  buildElevationProfile,
  getElevationGainLoss,
  getSmoothedElevationProfile
} from '@/lib/fitness/plannedRoute/elevation'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

// 0.01 degrees of latitude is about 1,112 m.
const leg = (from: number, to: number, elevation?: [number, number]) =>
  encodeLeg('snapped', [
    { lat: from, lng: 0, elevation: elevation ? elevation[0] : null },
    { lat: to, lng: 0, elevation: elevation ? elevation[1] : null }
  ])

const doc = (...legs: ReturnType<typeof leg>[]): PlannedRouteDocument => ({
  version: 1,
  waypoints: [],
  legs
})

describe('buildElevationProfile', () => {
  it('interpolates a middle leg without elevation', () => {
    const profile = buildElevationProfile(
      doc(leg(0, 0.01, [0, 100]), leg(0.01, 0.02), leg(0.02, 0.03, [100, 300]))
    )
    const middle = profile.slice(2, 4).map((point) => point.elevationMeters)
    expect(middle[0]).toBeCloseTo(100, 0)
    expect(middle[1]).toBeCloseTo(100, 0)
  })

  it('ramps between known sides', () => {
    const profile = buildElevationProfile(
      doc(leg(0, 0.01, [0, 0]), leg(0.01, 0.02), leg(0.02, 0.03, [100, 100]))
    )
    const [, , start, end] = profile.map((point) => point.elevationMeters)
    expect(start).toBeCloseTo(0, 0)
    expect(end).toBeCloseTo(100, 0)
  })

  it.each([
    { description: 'a first leg without elevation', first: true },
    { description: 'a last leg without elevation', first: false }
  ])('stays flat at the known side for $description', ({ first }) => {
    const profile = buildElevationProfile(
      first
        ? doc(leg(0, 0.01), leg(0.01, 0.02, [50, 60]))
        : doc(leg(0, 0.01, [50, 60]), leg(0.01, 0.02))
    )
    const unknown = first ? profile.slice(0, 2) : profile.slice(2)
    const expected = first ? 50 : 60
    unknown.forEach((point) => expect(point.elevationMeters).toBe(expected))
  })

  it('gives an empty profile when no leg has elevation', () => {
    expect(buildElevationProfile(doc(leg(0, 0.01)))).toEqual([])
  })

  it('keeps distances non-decreasing', () => {
    const distances = buildElevationProfile(
      doc(leg(0, 0.01, [0, 1]), leg(0.01, 0.02), leg(0.02, 0.03, [1, 2]))
    ).map((point) => point.distanceMeters)
    expect(distances).toEqual([...distances].sort((a, b) => a - b))
  })
})

describe('getSmoothedElevationProfile', () => {
  it('returns empty and single-point input as is', () => {
    expect(getSmoothedElevationProfile([])).toEqual([])
    const single = [{ distanceMeters: 0, elevationMeters: 5 }]
    expect(getSmoothedElevationProfile(single)).toBe(single)
  })

  it('ends on the last distance', () => {
    const smoothed = getSmoothedElevationProfile([
      { distanceMeters: 0, elevationMeters: 0 },
      { distanceMeters: 100, elevationMeters: 10 }
    ])
    expect(smoothed[smoothed.length - 1].distanceMeters).toBe(100)
  })
})

describe('getElevationGainLoss', () => {
  it('ignores alternating noise on a flat line', () => {
    const profile = Array.from({ length: 301 }, (_, i) => ({
      distanceMeters: i * 30,
      elevationMeters: 100 + (i % 2 === 0 ? 1 : -1)
    }))
    const result = getElevationGainLoss(profile)
    expect(result?.gainMeters).toBeLessThan(5)
    expect(result?.lossMeters).toBeLessThan(5)
  })

  it('counts a clean climb', () => {
    const profile = Array.from({ length: 168 }, (_, i) => ({
      distanceMeters: i * 30,
      elevationMeters: Math.min(100, (i * 30 * 100) / 5000)
    }))
    const result = getElevationGainLoss(profile)
    expect(result?.gainMeters).toBeGreaterThan(95)
    expect(result?.gainMeters).toBeLessThan(105)
    expect(result?.lossMeters).toBeLessThan(5)
  })

  it('returns null for a single point', () => {
    expect(
      getElevationGainLoss([{ distanceMeters: 0, elevationMeters: 1 }])
    ).toBeNull()
  })
})
