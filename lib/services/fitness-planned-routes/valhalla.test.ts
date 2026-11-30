import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import { decodeLeg, encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import {
  PLANNED_ROUTE_LIMITS,
  PLANNED_ROUTE_SPORT_KEYS,
  PlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'
import {
  LookupError,
  LookupFetch
} from '@/lib/services/gallery/lookups/lookupRequest'
import {
  createCircuitBreaker,
  createLimiter
} from '@/lib/services/gallery/lookups/rateLimit'
import { encodePolyline } from '@/lib/utils/polyline'

import noRoute from './__fixtures__/valhalla-no-route.json'
import twoLegs from './__fixtures__/valhalla-two-legs.json'
import {
  getRouteDirections,
  getValhallaCosting,
  mergeLegElevation
} from './valhalla'

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(() => ({ host: 'llun.test', languages: ['en'] }))
}))

const ENDPOINT = 'https://valhalla.test/v1'
const POINTS = [
  { lat: 52.358, lng: 4.8686 },
  { lat: 52.3579, lng: 4.8813 },
  { lat: 52.355, lng: 4.901 }
]

const respond = (statusCode: number, body: unknown) =>
  vi.fn(async () => ({
    statusCode,
    headers: {},
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })) as unknown as ReturnType<typeof vi.fn> & LookupFetch

const setup = () => ({
  provider: {
    name: 'Valhalla',
    limiter: createLimiter({ maxConcurrent: 1, minIntervalMs: 0 }),
    breaker: createCircuitBreaker(),
    timeoutMs: 5_000,
    connectTimeoutMs: 2_000,
    maxBodyBytes: 1024 * 1024
  }
})

const run = (
  fetch: LookupFetch,
  overrides: Partial<Parameters<typeof getRouteDirections>[0]> = {}
) =>
  getRouteDirections({
    sport: 'ride',
    points: POINTS,
    endpoint: ENDPOINT,
    host: 'llun.test',
    fetch,
    ...setup(),
    ...overrides
  })

const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as LookupError
  }
  throw new Error('expected a failure')
}

describe('getRouteDirections', () => {
  it('turns a real answer into snapped legs with an elevation per point', async () => {
    const result = await run(respond(200, twoLegs))

    if (result.status !== 'ok') throw new Error('expected ok')
    expect(result.legs).toHaveLength(2)
    result.legs.forEach((leg, index) => {
      expect(leg.kind).toBe('snapped')
      const decoded = decodeLeg(leg)!
      expect(leg.elevation).toHaveLength(decoded.length)
      expect(haversineMeters(decoded[0], POINTS[index])).toBeLessThan(100)
      expect(
        haversineMeters(decoded[decoded.length - 1], POINTS[index + 1])
      ).toBeLessThan(100)
    })
  })

  it('has no elevation when the answer carries none', async () => {
    const shape = encodePolyline(
      [
        { lat: 52.358, lng: 4.8686 },
        { lat: 52.3579, lng: 4.8813 }
      ],
      6
    )
    const result = await run(respond(200, { trip: { legs: [{ shape }] } }), {
      points: POINTS.slice(0, 2)
    })

    if (result.status !== 'ok') throw new Error('expected ok')
    expect(result.legs[0].elevation).toBeNull()
  })

  it.each(PLANNED_ROUTE_SPORT_KEYS.map((sport) => ({ sport })))(
    'posts the locations, options and costing for $sport',
    async ({ sport }) => {
      const fetch = respond(200, twoLegs)
      await run(fetch, { sport })

      const request = vi.mocked(fetch).mock.calls[0][0]
      expect(request.method).toBe('POST')
      expect(request.url).toBe(`${ENDPOINT}/route`)
      expect(JSON.parse(request.body as string)).toEqual({
        locations: POINTS.map(({ lat, lng }) => ({ lat, lon: lng })),
        ...getValhallaCosting(sport),
        directions_type: 'none',
        elevation_interval: 30,
        units: 'kilometers'
      })
    }
  )

  it.each([
    { sport: 'ride', expected: { bicycle: { bicycle_type: 'road' } } },
    { sport: 'gravel_ride', expected: { bicycle: { bicycle_type: 'cross' } } },
    {
      sport: 'mountain_bike_ride',
      expected: { bicycle: { bicycle_type: 'mountain' } }
    },
    { sport: 'ebike_ride', expected: { bicycle: { bicycle_type: 'hybrid' } } },
    { sport: 'run', expected: undefined },
    { sport: 'walk', expected: undefined },
    {
      sport: 'trail_run',
      expected: { pedestrian: { max_hiking_difficulty: 3 } }
    },
    { sport: 'hike', expected: { pedestrian: { max_hiking_difficulty: 3 } } }
  ] as { sport: PlannedRouteSport; expected: unknown }[])(
    'maps $sport to its costing options',
    ({ sport, expected }) => {
      const costing = getValhallaCosting(sport)
      expect(costing.costing).toBe(
        expected && 'bicycle' in (expected as object) ? 'bicycle' : 'pedestrian'
      )
      expect(
        'costing_options' in costing ? costing.costing_options : undefined
      ).toEqual(expected)
    }
  )

  it('sends the api key in the URL only when given, and the client id header', async () => {
    const without = respond(200, twoLegs)
    await run(without)
    expect(vi.mocked(without).mock.calls[0][0].url).not.toContain('api_key')
    expect(vi.mocked(without).mock.calls[0][0].headers).toMatchObject({
      'X-Client-Id': 'llun.test',
      'Content-Type': 'application/json'
    })

    const withKey = respond(200, twoLegs)
    await run(withKey, { apiKey: 'a b&c' })
    expect(vi.mocked(withKey).mock.calls[0][0].url).toBe(
      `${ENDPOINT}/route?api_key=a%20b%26c`
    )
  })

  it('reports no route for a Valhalla 400 with an error code', async () => {
    expect(await run(respond(400, noRoute))).toEqual({ status: 'no-route' })
  })

  it('treats a 400 without an error code as an http failure', async () => {
    const error = await failureOf(run(respond(400, 'bad')))
    expect(error.code).toBe('http')
  })

  it('opens the breaker on a 500', async () => {
    const { provider } = setup()
    const error = await failureOf(run(respond(500, 'x'), { provider }))

    expect(error.code).toBe('unavailable')
    expect(provider.breaker.isOpen()).toBe(true)
  })

  it.each([
    { description: 'invalid JSON', body: 'not json' },
    {
      description: 'a wrong leg count',
      body: { trip: { legs: [twoLegs.trip.legs[0]] } }
    },
    {
      description: 'an undecodable shape',
      body: {
        trip: {
          legs: [{ shape: '\u0001bad' }, { shape: twoLegs.trip.legs[1].shape }]
        }
      }
    },
    {
      description: 'a one-point shape',
      body: {
        trip: {
          legs: [
            { shape: encodePolyline([POINTS[0]], 6) },
            { shape: twoLegs.trip.legs[1].shape }
          ]
        }
      }
    }
  ])('fails with parse for $description', async ({ body }) => {
    const error = await failureOf(run(respond(200, body)))
    expect(error.code).toBe('parse')
  })

  it('keeps the key and URL out of a network failure message', async () => {
    const fetch = vi.fn(async () => {
      throw new Error(`connect failed for ${ENDPOINT}/route?api_key=s3cret`)
    }) as unknown as LookupFetch
    const error = await failureOf(run(fetch, { apiKey: 's3cret' }))

    expect(error.code).toBe('network')
    expect(error.message).not.toContain('s3cret')
    expect(error.message).not.toContain(ENDPOINT)
  })
})

describe('mergeLegElevation', () => {
  // About 111 m per 0.001 degree of latitude.
  const line = [
    { lat: 0, lng: 0 },
    { lat: 0.001, lng: 0 },
    { lat: 0.002, lng: 0 }
  ]

  it('interpolates elevation on the vertices', () => {
    const length = haversineMeters(line[0], line[2])
    const result = mergeLegElevation(line, [100, 200], length)

    expect(result).toHaveLength(3)
    expect(result[0].elevation).toBe(100)
    expect(result[1].elevation).toBe(150)
    expect(result[2].elevation).toBe(200)
  })

  it('inserts points along a long straight segment', () => {
    const ends = [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 300 / 111_195 }
    ]
    const length = haversineMeters(ends[0], ends[1])
    const samples = Array.from({ length: 11 }, (_, i) => i * 10)
    const result = mergeLegElevation(ends, samples, length / 10)

    expect(result).toHaveLength(11)
    expect(result.map((point) => point.elevation)).toEqual(samples)
    const lngs = result.map((point) => point.lng)
    expect([...lngs].sort((a, b) => a - b)).toEqual(lngs)
    expect(result[5].lng).toBeCloseTo(ends[1].lng / 2, 6)
  })

  it('returns nulls with fewer than two samples or no interval', () => {
    expect(
      mergeLegElevation(line, [5], 30).map((point) => point.elevation)
    ).toEqual([null, null, null])
    expect(
      mergeLegElevation(line, [5, 6], 0).map((point) => point.elevation)
    ).toEqual([null, null, null])
  })

  it('inserts no sample points when they would push the leg past the point cap', () => {
    // Vertices 1 m apart, then one 100 km straight that would take thousands
    // of 30 m samples.
    const dense = PLANNED_ROUTE_LIMITS.maxLegPoints - 2
    const vertices = [
      ...Array.from({ length: dense }, (_, i) => ({
        lat: 0,
        lng: i / 111_195
      })),
      { lat: 0, lng: (dense + 100_000) / 111_195 }
    ]
    const length = haversineMeters(vertices[0], vertices[vertices.length - 1])
    const samples = Array.from(
      { length: Math.floor(length / 30) + 2 },
      () => 10
    )
    const result = mergeLegElevation(vertices, samples, 30)

    expect(result).toHaveLength(vertices.length)
    expect(result.every((point) => point.elevation === 10)).toBe(true)
    expect(decodeLeg(encodeLeg('snapped', result))).not.toBeNull()
  })

  it.each([
    { description: 'a no-data sample', sample: -32768 },
    { description: 'a sample above the limit', sample: 9001 },
    { description: 'a non-finite sample', sample: Number.NaN }
  ])('drops the whole leg elevation for $description', ({ sample }) => {
    const length = haversineMeters(line[0], line[2])
    const result = mergeLegElevation(line, [100, sample, 120], length / 2)

    expect(result.map((point) => point.elevation)).toEqual([null, null, null])
    expect(encodeLeg('snapped', result).elevation).toBeNull()
  })

  it('rounds elevation to 0.1', () => {
    const result = mergeLegElevation(
      line,
      [100, 100.123, 100.456],
      haversineMeters(line[0], line[1])
    )
    expect(result.map((point) => point.elevation)).toEqual([100, 100.1, 100.5])
  })
})
