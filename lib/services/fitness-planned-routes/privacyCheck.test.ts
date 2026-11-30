import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

import { routeTouchesPrivacyLocation } from './privacyCheck'

// Three points a little over 1 km apart along a meridian.
const doc: PlannedRouteDocument = {
  version: 1,
  waypoints: [
    { lat: 52, lng: 5 },
    { lat: 52.01, lng: 5 },
    { lat: 52.02, lng: 5 }
  ],
  legs: [
    encodeLeg('straight', [
      { lat: 52, lng: 5, elevation: null },
      { lat: 52.01, lng: 5, elevation: null }
    ]),
    encodeLeg('straight', [
      { lat: 52.01, lng: 5, elevation: null },
      { lat: 52.02, lng: 5, elevation: null }
    ])
  ]
}

const zone = (lat: number) => ({ lat, lng: 5, radiusMeters: 200 as const })

describe('routeTouchesPrivacyLocation', () => {
  it.each([
    { description: 'the start is inside a zone', locations: [zone(52)] },
    { description: 'the end is inside a zone', locations: [zone(52.02)] },
    {
      description: 'one of several zones holds an end',
      locations: [zone(40), zone(52.02)]
    }
  ])('is true when $description', ({ locations }) => {
    expect(routeTouchesPrivacyLocation(doc, locations)).toBe(true)
  })

  it.each([
    { description: 'there are no zones', route: doc, locations: [] },
    {
      description: 'only the middle passes through a zone',
      route: doc,
      locations: [zone(52.01)]
    },
    {
      description: 'the route has fewer than 2 points',
      route: { version: 1 as const, waypoints: [], legs: [] },
      locations: [zone(52)]
    }
  ])('is false when $description', ({ route, locations }) => {
    expect(routeTouchesPrivacyLocation(route, locations)).toBe(false)
  })
})
