import {
  buildPreviewPolyline,
  decodeLeg,
  decodePreviewPolyline,
  encodeLeg,
  getLegDistanceMeters,
  getPointsDistanceMeters,
  getRouteDistanceMeters,
  getRoutePoints
} from '@/lib/fitness/plannedRoute/geometry'
import {
  PLANNED_ROUTE_LIMITS,
  PlannedRouteDocument
} from '@/lib/fitness/plannedRoute/types'

const p = (lat: number, lng: number, elevation: number | null = null) => ({
  lat,
  lng,
  elevation
})

describe('decodeLeg', () => {
  it('zips elevation onto the decoded points', () => {
    const leg = encodeLeg('snapped', [p(1, 1, 10), p(1.01, 1, 20)])
    expect(decodeLeg(leg)).toEqual([p(1, 1, 10), p(1.01, 1, 20)])
  })

  it('gives every point a null elevation when the leg has none', () => {
    const leg = encodeLeg('straight', [p(1, 1), p(1.01, 1)])
    expect(decodeLeg(leg)?.map((point) => point.elevation)).toEqual([
      null,
      null
    ])
  })

  it('returns null when the elevation count differs', () => {
    const leg = encodeLeg('snapped', [p(1, 1, 10), p(1.01, 1, 20)])
    expect(decodeLeg({ ...leg, elevation: [10] })).toBeNull()
  })

  it('returns null when the leg has more points than the budget it is given', () => {
    const leg = encodeLeg('file', [p(1, 1), p(1.01, 1), p(1.02, 1)])

    expect(decodeLeg(leg, 3)).toHaveLength(3)
    expect(decodeLeg(leg, 2)).toBeNull()
  })

  it('keeps the leg cap when the budget is larger', () => {
    const leg = encodeLeg(
      'file',
      Array.from({ length: PLANNED_ROUTE_LIMITS.maxLegPoints + 1 }, (_, i) =>
        p(i * 0.00001, 1)
      )
    )

    expect(decodeLeg(leg, Number.MAX_SAFE_INTEGER)).toBeNull()
  })

  it.each([
    { description: 'a malformed line', line: '!!' },
    { description: 'a single point', line: encodeLeg('file', [p(1, 1)]).line }
  ])('returns null for $description', ({ line }) => {
    expect(decodeLeg({ kind: 'file', line, elevation: null })).toBeNull()
  })
})

describe('encodeLeg', () => {
  it('rounds elevation to 0.1 when every point has one', () => {
    expect(
      encodeLeg('file', [p(1, 1, 10.04), p(2, 2, 10.06)]).elevation
    ).toEqual([10, 10.1])
  })

  it('drops elevation when any point lacks it', () => {
    expect(encodeLeg('file', [p(1, 1, 10), p(2, 2)]).elevation).toBeNull()
  })
})

describe('distance helpers', () => {
  it('measures two points 0.01 degrees of latitude apart', () => {
    const meters = getPointsDistanceMeters([
      { lat: 0, lng: 0 },
      { lat: 0.01, lng: 0 }
    ])
    expect(meters).toBeGreaterThan(1100)
    expect(meters).toBeLessThan(1125)
  })

  it('gives zero for a leg that cannot be decoded', () => {
    expect(
      getLegDistanceMeters({ kind: 'file', line: '!!', elevation: null })
    ).toBe(0)
  })
})

describe('getRoutePoints', () => {
  const doc: PlannedRouteDocument = {
    version: 1,
    waypoints: [],
    legs: [
      encodeLeg('snapped', [p(0, 0), p(0.01, 0)]),
      encodeLeg('snapped', [p(0.01, 0), p(0.02, 0)]),
      { kind: 'file', line: '!!', elevation: null }
    ]
  }

  it('includes a shared vertex once and skips undecodable legs', () => {
    expect(getRoutePoints(doc).map((point) => point.lat)).toEqual([
      0, 0.01, 0.02
    ])
  })

  it('sums the leg distances', () => {
    expect(getRouteDistanceMeters(doc)).toBeCloseTo(2224, -1)
  })
})

describe('buildPreviewPolyline', () => {
  const zigzag = Array.from({ length: 5000 }, (_, i) =>
    p(0.0001 * i, i % 2 === 0 ? 0 : 0.01)
  )
  const doc: PlannedRouteDocument = {
    version: 1,
    waypoints: [],
    legs: [
      encodeLeg('snapped', zigzag.slice(0, 2500)),
      encodeLeg('snapped', zigzag.slice(2500))
    ]
  }

  it('stays within the cap and keeps the first and last points', () => {
    const preview = decodePreviewPolyline(buildPreviewPolyline(doc))
    expect(preview.length).toBeLessThanOrEqual(120)
    expect(preview[0].lat).toBeCloseTo(0, 5)
    expect(preview[preview.length - 1].lat).toBeCloseTo(0.4999, 5)
  })

  it('samples evenly, ends included, when simplifying cannot reach the cap', () => {
    // Swings of 55 km survive every simplification pass.
    const wide = Array.from({ length: 400 }, (_, i) =>
      p(0.001 * i, i % 2 === 0 ? 0 : 0.5)
    )
    const preview = decodePreviewPolyline(
      buildPreviewPolyline({
        version: 1,
        waypoints: [],
        legs: [encodeLeg('file', wide)]
      })
    )

    expect(preview).toHaveLength(120)
    expect(preview[0].lat).toBeCloseTo(0, 5)
    expect(preview[119].lat).toBeCloseTo(0.399, 5)
  })

  it('gives an empty string for fewer than two points', () => {
    expect(buildPreviewPolyline({ version: 1, waypoints: [], legs: [] })).toBe(
      ''
    )
  })

  it('gives no points for a malformed preview', () => {
    expect(decodePreviewPolyline('!!')).toEqual([])
  })
})
