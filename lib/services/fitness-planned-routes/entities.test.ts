import { FitnessPlannedRoute } from '@/lib/types/database/fitnessPlannedRoute'

import { toPlannedRouteEntity, toPlannedRouteSummaryEntity } from './entities'

const stored = (
  overrides: Partial<FitnessPlannedRoute> = {}
): FitnessPlannedRoute => ({
  id: 'route-1',
  actorId: 'https://llun.test/users/test1',
  name: 'Loop',
  sport: 'ride',
  distanceMeters: 1234,
  previewPolyline: 'abc',
  route: { version: 1, waypoints: [], legs: [] },
  createdAt: 1000,
  updatedAt: 2000,
  ...overrides
})

describe('toPlannedRouteEntity', () => {
  it('maps missing optional fields to null and hides the actor', () => {
    const entity = toPlannedRouteEntity(stored())

    expect(entity).toEqual({
      id: 'route-1',
      name: 'Loop',
      description: null,
      sport: 'ride',
      distanceMeters: 1234,
      elevationGainMeters: null,
      elevationLossMeters: null,
      previewPolyline: 'abc',
      route: { version: 1, waypoints: [], legs: [] },
      shareToken: null,
      createdAt: 1000,
      updatedAt: 2000
    })
    expect('actorId' in entity).toBe(false)
  })

  it('keeps the stored values', () => {
    const entity = toPlannedRouteEntity(
      stored({
        description: 'Hilly',
        elevationGainMeters: 12.3,
        elevationLossMeters: 4.5,
        shareToken: 'token'
      })
    )

    expect(entity).toMatchObject({
      description: 'Hilly',
      elevationGainMeters: 12.3,
      elevationLossMeters: 4.5,
      shareToken: 'token'
    })
  })
})

describe('toPlannedRouteSummaryEntity', () => {
  it('reports whether a link exists without the token or the document', () => {
    const { route: _route, ...summary } = stored({ shareToken: 'token' })
    const entity = toPlannedRouteSummaryEntity(summary)

    expect(entity.shared).toBe(true)
    expect('shareToken' in entity).toBe(false)
    expect('route' in entity).toBe(false)
    expect('actorId' in entity).toBe(false)
    expect(
      toPlannedRouteSummaryEntity({ ...summary, shareToken: undefined })
    ).toMatchObject({ shared: false, description: null })
  })
})
