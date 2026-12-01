import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

import { computePlannedRouteTotals } from './totals'

// A steady 1 km climb of 100.04 m, then back down: 0.01 degree is about 1.1 km.
const doc = (withElevation: boolean): PlannedRouteDocument => ({
  version: 1,
  waypoints: [
    { lat: 0, lng: 0 },
    { lat: 0.01, lng: 0 },
    { lat: 0, lng: 0 }
  ],
  legs: [
    encodeLeg('snapped', [
      { lat: 0, lng: 0, elevation: withElevation ? 0 : null },
      { lat: 0.01, lng: 0, elevation: withElevation ? 100.04 : null }
    ]),
    encodeLeg('snapped', [
      { lat: 0.01, lng: 0, elevation: withElevation ? 100.04 : null },
      { lat: 0, lng: 0, elevation: withElevation ? 0 : null }
    ])
  ]
})

describe('computePlannedRouteTotals', () => {
  it('sums distance and rounds gain and loss to 0.1 m', () => {
    const totals = computePlannedRouteTotals(doc(true))
    const leg = haversineMeters({ lat: 0, lng: 0 }, { lat: 0.01, lng: 0 })

    expect(totals.distanceMeters).toBeCloseTo(leg * 2, 3)
    expect(totals.elevationGainMeters).not.toBeNull()
    expect(totals.elevationLossMeters).not.toBeNull()
    for (const value of [
      totals.elevationGainMeters,
      totals.elevationLossMeters
    ]) {
      expect(Math.round((value as number) * 10) / 10).toBe(value)
      expect(value).toBeGreaterThan(50)
    }
    expect(totals.previewPolyline).not.toBe('')
  })

  it('answers null gain and loss for a route without elevation', () => {
    const totals = computePlannedRouteTotals(doc(false))

    expect(totals.elevationGainMeters).toBeNull()
    expect(totals.elevationLossMeters).toBeNull()
    expect(totals.distanceMeters).toBeGreaterThan(0)
  })
})
