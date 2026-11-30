import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'

import {
  UNRESOLVED_SHARED_ROUTE_METADATA,
  buildSharedRouteMetadata
} from './sharedRouteMetadata'
import { SharedRouteView } from './sharedRouteView'

const view: SharedRouteView = {
  name: 'Sunday Loop',
  description: 'Coffee stop',
  sport: 'ride',
  distanceMeters: 36_000,
  elevationGainMeters: 40,
  elevationLossMeters: 38,
  movingSeconds: 5891,
  doc: {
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
  owner: { name: 'Alice Rider', handle: '@alice@llun.test', initials: 'AR' },
  publicUrl: 'https://llun.test/u/routes/tok123'
}

describe('buildSharedRouteMetadata', () => {
  it('titles the card after the route and describes its sport and totals', () => {
    const metadata = buildSharedRouteMetadata({ view, siteName: 'llun.social' })

    expect(metadata.title).toBe('Sunday Loop')
    expect(metadata.description).toBe('Ride · 36.0 km · 40 m gain')
    expect(metadata.openGraph).toEqual({
      type: 'website',
      title: 'Sunday Loop',
      description: 'Ride · 36.0 km · 40 m gain',
      siteName: 'llun.social',
      url: 'https://llun.test/u/routes/tok123'
    })
  })

  it('keeps the share out of search indexes and carries no image', () => {
    const metadata = buildSharedRouteMetadata({ view, siteName: 'llun.social' })

    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.openGraph).not.toHaveProperty('images')
    expect(metadata.twitter).toBeUndefined()
  })

  it('drops og:site_name when the instance name is blank', () => {
    expect(
      buildSharedRouteMetadata({ view, siteName: '   ' }).openGraph?.siteName
    ).toBeUndefined()
  })
})

describe('UNRESOLVED_SHARED_ROUTE_METADATA', () => {
  it('publishes no card for a share that will not render', () => {
    expect(UNRESOLVED_SHARED_ROUTE_METADATA).toEqual({
      title: 'Route',
      robots: { index: false, follow: false }
    })
  })
})
