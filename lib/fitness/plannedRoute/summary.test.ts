import {
  estimatePlannedRouteSeconds,
  formatPlannedRouteFacts,
  formatPlannedRouteSeconds
} from './summary'

describe('formatPlannedRouteFacts', () => {
  it.each([
    {
      description: 'sport, distance, gain and the estimate',
      route: { sport: 'ride', distanceMeters: 36_000, elevationGainMeters: 40 },
      seconds: 5880,
      expected: 'Ride · 36.0 km · 40 m gain · 1h 38m'
    },
    {
      description: 'no gain when the route has no elevation',
      route: { sport: 'run', distanceMeters: 5200, elevationGainMeters: null },
      seconds: null,
      expected: 'Run · 5.20 km'
    },
    {
      description: 'a flat route as 0 m gain',
      route: { sport: 'walk', distanceMeters: 3000, elevationGainMeters: 0 },
      seconds: 3000,
      expected: 'Walk · 3.00 km · 0 m gain · 50m'
    },
    {
      description: 'the raw label for a sport the planner does not offer',
      route: {
        sport: 'kayak',
        distanceMeters: 12_000,
        elevationGainMeters: null
      },
      seconds: null,
      expected: 'kayak · 12.0 km'
    }
  ])('lists $description', ({ route, seconds, expected }) => {
    expect(formatPlannedRouteFacts(route, seconds)).toBe(expected)
  })
})

describe('estimatePlannedRouteSeconds', () => {
  it('uses the given speed for a planner sport', () => {
    expect(estimatePlannedRouteSeconds(36_000, 'ride', { ride: 10 })).toBe(3600)
  })

  it('times another sport at the default ride speed and ignores the speeds', () => {
    expect(estimatePlannedRouteSeconds(22_000, 'kayak', { ride: 10 })).toBe(
      3600
    )
  })
})

describe('formatPlannedRouteSeconds', () => {
  it('is null without an estimate', () => {
    expect(formatPlannedRouteSeconds(null)).toBeNull()
  })
})
