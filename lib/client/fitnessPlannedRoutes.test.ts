import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  createFitnessPlannedRoute,
  deleteFitnessPlannedRoute,
  getFitnessRouteDirections,
  isNoRouteError,
  shareFitnessPlannedRoute,
  unshareFitnessPlannedRoute,
  updateFitnessPlannedRoute
} from './fitnessPlannedRoutes'
import { ApiRequestError } from './http'

enableFetchMocks()

const document = {
  version: 1 as const,
  waypoints: [
    { lat: 1, lng: 2 },
    { lat: 3, lng: 4 }
  ],
  legs: [{ kind: 'straight' as const, line: 'abc', elevation: null }]
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

describe('fitnessPlannedRoutes client module', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
  })

  it('creates a route and returns it', async () => {
    const route = { id: 'r1', name: 'Loop' }
    fetchMock.mockResponseOnce(JSON.stringify({ route }))
    const input = { name: 'Loop', sport: 'ride' as const, route: document }

    expect(await createFitnessPlannedRoute(input)).toEqual(route)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/fitness/routes', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(input)
    })
  })

  it('updates a route by its encoded id', async () => {
    const route = { id: 'a/b', name: 'Renamed' }
    fetchMock.mockResponseOnce(JSON.stringify({ route }))

    expect(await updateFitnessPlannedRoute('a/b', { name: 'Renamed' })).toEqual(
      route
    )
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/fitness/routes/a%2Fb', {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: 'Renamed' })
    })
  })

  it('deletes a route', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }))

    await deleteFitnessPlannedRoute('r1')

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/fitness/routes/r1', {
      method: 'DELETE',
      headers: JSON_HEADERS
    })
  })

  it('shares a route and returns its token', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ shareToken: 'tok' }))

    expect(await shareFitnessPlannedRoute('r1')).toBe('tok')
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/fitness/routes/r1/share', {
      method: 'POST',
      headers: JSON_HEADERS
    })
  })

  it('stops sharing a route', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ shared: false }))

    await unshareFitnessPlannedRoute('r1')

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/fitness/routes/r1/share', {
      method: 'DELETE',
      headers: JSON_HEADERS
    })
  })

  it('asks for directions and returns the legs', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ legs: document.legs }))
    const points = document.waypoints

    expect(await getFitnessRouteDirections({ sport: 'run', points })).toEqual(
      document.legs
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/fitness/routes/directions',
      {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ sport: 'run', points })
      }
    )
  })

  it('throws an error carrying the status and server message', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({ error: 'No route found between these points' }),
      { status: 404 }
    )

    const error = await getFitnessRouteDirections({
      sport: 'run',
      points: document.waypoints
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiRequestError)
    expect((error as ApiRequestError).status).toBe(404)
    expect((error as ApiRequestError).message).toBe(
      'No route found between these points'
    )
    expect(isNoRouteError(error)).toBe(true)
  })

  it.each([
    { description: 'a 503', error: new ApiRequestError('down', 503) },
    {
      description: 'a 422 for a body the server cannot read',
      error: new ApiRequestError('Unprocessable Entity', 422)
    },
    { description: 'a plain error', error: new Error('offline') }
  ])('does not treat $description as no route', ({ error }) => {
    expect(isNoRouteError(error)).toBe(false)
  })

  it('falls back to a generic message for an empty error body', async () => {
    fetchMock.mockResponseOnce('', { status: 500 })

    await expect(shareFitnessPlannedRoute('r1')).rejects.toThrow(
      'Failed to share the route.'
    )
  })
})
