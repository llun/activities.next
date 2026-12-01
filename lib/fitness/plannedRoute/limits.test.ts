import {
  PlannedRouteLimit,
  getPlannedRouteLimit,
  getPlannedRouteLimitMessage
} from '@/lib/fitness/plannedRoute/limits'
import { PLANNED_ROUTE_LIMITS } from '@/lib/fitness/plannedRoute/types'

// Points about 1 m apart along the equator.
const line = (count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => ({
    lat: 0,
    lng: (from + i) / 111_320
  }))

const twoWaypoints = [{}, {}]

describe('getPlannedRouteLimit', () => {
  it('is null for a route inside every limit', () => {
    expect(
      getPlannedRouteLimit({ waypoints: twoWaypoints, legs: [line(100)] })
    ).toBeNull()
  })

  it('names too many waypoints', () => {
    const count = PLANNED_ROUTE_LIMITS.maxWaypoints + 1
    expect(
      getPlannedRouteLimit({
        waypoints: Array.from({ length: count }, () => ({})),
        legs: Array.from({ length: count - 1 }, (_, i) => line(2, i))
      })
    ).toBe('waypoints')
  })

  it('names a stretch with too many points', () => {
    expect(
      getPlannedRouteLimit({
        waypoints: twoWaypoints,
        legs: [line(PLANNED_ROUTE_LIMITS.maxLegPoints + 1)]
      })
    ).toBe('leg-points')
  })

  it('counts a point two stretches share in each of them', () => {
    const perLeg = PLANNED_ROUTE_LIMITS.maxRoutePoints / 5
    // Five stretches of 10,000 points: 50,000 with the shared points repeated.
    const legs = Array.from({ length: 5 }, (_, i) =>
      line(perLeg, i * (perLeg - 1))
    )
    const waypoints = Array.from({ length: 6 }, () => ({}))
    expect(getPlannedRouteLimit({ waypoints, legs })).toBeNull()
    legs[0] = line(perLeg + 1)
    expect(getPlannedRouteLimit({ waypoints, legs })).toBe('route-points')
  })

  it('names a route longer than the distance limit', () => {
    // About 1 % over, whatever earth radius the distance uses.
    const lng = (PLANNED_ROUTE_LIMITS.maxDistanceMeters * 1.01) / 111_320
    expect(
      getPlannedRouteLimit({
        waypoints: twoWaypoints,
        legs: [
          [
            { lat: 0, lng: 0 },
            { lat: 0, lng }
          ]
        ]
      })
    ).toBe('distance')
  })
})

describe('getPlannedRouteLimitMessage', () => {
  it.each<{ limit: PlannedRouteLimit; message: string }>([
    {
      limit: 'waypoints',
      message: 'A route can have at most 200 points. Remove some to save it.'
    },
    {
      limit: 'leg-points',
      message:
        'A stretch between two points can have at most 20,000 points along it. Add a point in between to save it.'
    },
    {
      limit: 'route-points',
      message:
        'A route can have at most 50,000 points along its line. Shorten it to save it.'
    },
    {
      limit: 'distance',
      message: 'A route can be at most 2,000 km long. Shorten it to save it.'
    }
  ])('describes $limit', ({ limit, message }) => {
    expect(getPlannedRouteLimitMessage(limit)).toBe(message)
  })
})
