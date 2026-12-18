/** @vitest-environment jsdom */
import fetchMock from 'jest-fetch-mock'

import { getFitnessRecords } from './fitnessRecords'

describe('getFitnessRecords', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
  })

  it('asks for the season with the viewer’s zone', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ range: '2026' }), {
      status: 200
    })

    expect(await getFitnessRecords('2026', 'Pacific/Auckland')).toEqual({
      range: '2026'
    })
    const url = new URL(String(fetchMock.mock.calls[0][0]), window.origin)
    expect(url.pathname).toBe('/api/v1/fitness/records')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      range: '2026',
      time_zone: 'Pacific/Auckland'
    })
  })

  it('throws the API’s error when the request is refused', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ error: 'Bad Request' }), {
      status: 400
    })

    await expect(getFitnessRecords('all', 'UTC')).rejects.toThrow()
  })
})
