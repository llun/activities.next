import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { FitnessPlannedRoute } from '@/lib/types/database/fitnessPlannedRoute'

import { buildSharedRouteView } from './sharedRouteView'

const route: FitnessPlannedRoute = {
  id: 'route-1',
  actorId: 'https://llun.test/users/alice',
  name: 'Sunday Loop',
  description: 'Coffee stop',
  sport: 'ride',
  distanceMeters: 22_000,
  elevationGainMeters: 40,
  elevationLossMeters: 38,
  previewPolyline: '_p~iF~ps|U',
  route: {
    version: 1,
    waypoints: [
      { lat: 52, lng: 5 },
      { lat: 52.01, lng: 5 }
    ],
    legs: [
      encodeLeg('snapped', [
        { lat: 52, lng: 5, elevation: null },
        { lat: 52.01, lng: 5, elevation: null }
      ])
    ]
  },
  shareToken: 'tok123',
  createdAt: 1000,
  updatedAt: 2000
}

const owner = { name: 'Alice Rider', username: 'alice', domain: 'llun.test' }

describe('buildSharedRouteView', () => {
  it('carries the route, the owner line and the public URL', () => {
    const view = buildSharedRouteView({
      route,
      owner,
      origin: 'https://llun.test',
      token: 'tok123'
    })

    expect(view).toEqual({
      name: 'Sunday Loop',
      description: 'Coffee stop',
      sport: 'ride',
      distanceMeters: 22_000,
      elevationGainMeters: 40,
      elevationLossMeters: 38,
      // 22 km at the default 22 km/h ride speed.
      movingSeconds: 3600,
      doc: { ...route.route, waypoints: [] },
      owner: {
        name: 'Alice Rider',
        handle: '@alice@llun.test',
        initials: 'AR'
      },
      publicUrl: 'https://llun.test/u/routes/tok123'
    })
  })

  it('publishes no ids, timestamps or stored token of its own', () => {
    const view = buildSharedRouteView({
      route,
      owner,
      origin: 'https://llun.test',
      token: 'tok123'
    })

    for (const key of [
      'id',
      'actorId',
      'shareToken',
      'previewPolyline',
      'createdAt',
      'updatedAt'
    ]) {
      expect(view).not.toHaveProperty(key)
    }
    expect(JSON.stringify(view)).not.toContain('/users/alice')
  })

  it('publishes no waypoints, only the legs', () => {
    const view = buildSharedRouteView({
      route,
      owner,
      origin: 'https://llun.test',
      token: 'tok123'
    })

    expect(view.doc.waypoints).toEqual([])
    expect(view.doc.legs).toEqual(route.route.legs)
  })

  it('falls back to the username and nulls for missing fields', () => {
    const view = buildSharedRouteView({
      route: {
        ...route,
        description: undefined,
        elevationGainMeters: undefined,
        elevationLossMeters: undefined
      },
      owner: { name: '  ', username: 'alice', domain: 'llun.test' },
      origin: 'https://llun.test/',
      token: 'tok123'
    })

    expect(view.owner).toEqual({
      name: 'alice',
      handle: '@alice@llun.test',
      initials: 'A'
    })
    expect(view.description).toBeNull()
    expect(view.elevationGainMeters).toBeNull()
    expect(view.elevationLossMeters).toBeNull()
    expect(view.publicUrl).toBe('https://llun.test/u/routes/tok123')
  })
})
