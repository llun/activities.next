import { findTapTarget } from '@/app/(timeline)/fitness/routes/planner/routeHitTest'

// 0.001 degrees of latitude is about 110 m.
const at = (lat: number, lng: number) => ({ lat, lng })
const horizontal = (lat: number) => ({
  points: [at(lat, 0), at(lat, 0.02)]
})

describe('findTapTarget', () => {
  it('prefers a marker over a line under the tap', () => {
    const result = findTapTarget({
      tap: at(0, 0.01),
      toleranceMeters: 30,
      markers: [at(0.0001, 0.01)],
      legs: [horizontal(0)]
    })
    expect(result).toEqual({ type: 'marker', index: 0 })
  })

  it('picks the nearest of several markers', () => {
    const result = findTapTarget({
      tap: at(0, 0),
      toleranceMeters: 100,
      markers: [at(0.0006, 0), at(0.0002, 0)],
      legs: []
    })
    expect(result).toEqual({ type: 'marker', index: 1 })
  })

  it('hits the middle of a long segment and returns a point on it', () => {
    const result = findTapTarget({
      tap: at(0.0001, 0.01),
      toleranceMeters: 30,
      markers: [],
      legs: [horizontal(0)]
    })
    expect(result.type).toBe('leg')
    if (result.type !== 'leg') return
    expect(result.legIndex).toBe(0)
    expect(result.point.lat).toBeCloseTo(0, 9)
    expect(result.point.lng).toBeCloseTo(0.01, 9)
  })

  it('clamps to the end of a segment', () => {
    const result = findTapTarget({
      tap: at(0, -0.0001),
      toleranceMeters: 30,
      markers: [],
      legs: [horizontal(0)]
    })
    expect(result).toEqual({
      type: 'leg',
      legIndex: 0,
      point: at(0, 0)
    })
  })

  it('is the map just outside the tolerance', () => {
    const result = findTapTarget({
      tap: at(0.0005, 0.01),
      toleranceMeters: 30,
      markers: [at(0.01, 0.01)],
      legs: [horizontal(0)]
    })
    expect(result).toEqual({ type: 'map' })
  })

  it('narrows longitude by the latitude, so a tap far north still hits', () => {
    // At 60 degrees a degree of longitude is half as long: 0.0004 degrees
    // east of a north-south line is about 22 m, not 45 m.
    const result = findTapTarget({
      tap: at(60, 0.0004),
      toleranceMeters: 30,
      markers: [],
      legs: [{ points: [at(59.99, 0), at(60.01, 0)] }]
    })
    expect(result.type).toBe('leg')
    expect(
      findTapTarget({
        tap: at(60, 0.0006),
        toleranceMeters: 30,
        markers: [],
        legs: [{ points: [at(59.99, 0), at(60.01, 0)] }]
      })
    ).toEqual({ type: 'map' })
  })

  it('picks the nearer of two legs', () => {
    const result = findTapTarget({
      tap: at(0.0007, 0.01),
      toleranceMeters: 100,
      markers: [],
      legs: [horizontal(0), horizontal(0.001)]
    })
    expect(result.type === 'leg' && result.legIndex).toBe(1)
  })

  it('handles a zero length segment and an empty route', () => {
    expect(
      findTapTarget({
        tap: at(0, 0),
        toleranceMeters: 10,
        markers: [],
        legs: [{ points: [at(0, 0), at(0, 0)] }]
      }).type
    ).toBe('leg')
    expect(
      findTapTarget({
        tap: at(0, 0),
        toleranceMeters: 10,
        markers: [],
        legs: []
      })
    ).toEqual({ type: 'map' })
  })
})
