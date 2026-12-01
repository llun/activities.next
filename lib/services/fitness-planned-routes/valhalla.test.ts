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

const ENDPOINT = 'https://valhalla.test/route'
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
      expect(request.url).toBe(ENDPOINT)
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
    // The endpoint is the route action itself: nothing is appended to it.
    expect(vi.mocked(without).mock.calls[0][0].url).toBe(ENDPOINT)
    expect(vi.mocked(without).mock.calls[0][0].headers).toMatchObject({
      'X-Client-Id': 'llun.test',
      'Content-Type': 'application/json'
    })

    const withKey = respond(200, twoLegs)
    await run(withKey, { apiKey: 'a b&c' })
    expect(vi.mocked(withKey).mock.calls[0][0].url).toBe(
      `${ENDPOINT}?api_key=a+b%26c`
    )
  })

  it('reports no route for the recorded answer of a real server', async () => {
    expect(noRoute.error_code).toBe(171)
    expect(await run(respond(400, noRoute))).toEqual({ status: 'no-route' })
  })

  it.each([154, 170, 171, 441, 442])(
    'reports no route for Valhalla error code %i',
    async (code) => {
      expect(await run(respond(400, { ...noRoute, error_code: code }))).toEqual(
        { status: 'no-route' }
      )
    }
  )

  it.each([
    {
      description: 'an error code for a request the server rejects',
      body: { ...noRoute, error_code: 125 }
    },
    {
      description: 'an error code that is not a number',
      body: { ...noRoute, error_code: '171' }
    },
    { description: 'no error code', body: 'bad' }
  ])('treats a 400 with $description as an http failure', async ({ body }) => {
    const error = await failureOf(run(respond(400, body)))

    expect(error.code).toBe('http')
    expect(error.statusCode).toBe(400)
  })

  it.each([429, 500])(
    'opens the breaker on a %i and keeps the status on the error',
    async (statusCode) => {
      const { provider } = setup()
      const error = await failureOf(
        run(respond(statusCode, 'x'), { provider, apiKey: 's3cret' })
      )

      expect(error.code).toBe('unavailable')
      expect(error.statusCode).toBe(statusCode)
      expect(provider.breaker.isOpen()).toBe(true)
    }
  )

  it('reports no route for a stretch with more points than a leg can hold', async () => {
    const shapeOf = (count: number) =>
      encodePolyline(
        Array.from({ length: count }, (_, i) => ({ lat: i * 0.00001, lng: 0 })),
        6
      )
    const answer = (count: number) =>
      respond(200, { trip: { legs: [{ shape: shapeOf(count) }] } })
    const twoPoints = { points: POINTS.slice(0, 2) }

    const atLimit = await run(
      answer(PLANNED_ROUTE_LIMITS.maxLegPoints),
      twoPoints
    )
    expect(atLimit.status).toBe('ok')
    expect(
      await run(answer(PLANNED_ROUTE_LIMITS.maxLegPoints + 1), twoPoints)
    ).toEqual({ status: 'no-route' })
  })

  it('reports no route for legs that together have more points than a route can hold', async () => {
    const shape = encodePolyline(
      Array.from({ length: PLANNED_ROUTE_LIMITS.maxLegPoints }, (_, i) => ({
        lat: i * 0.00001,
        lng: 0
      })),
      6
    )
    const answer = (legs: number) =>
      respond(200, {
        trip: { legs: Array.from({ length: legs }, () => ({ shape })) }
      })
    const pointsFor = (legs: number) => ({
      points: Array.from({ length: legs + 1 }, () => POINTS[0])
    })

    // 40,000 points fit under the 50,000 of a route; 60,000 do not.
    expect((await run(answer(2), pointsFor(2))).status).toBe('ok')
    expect(await run(answer(3), pointsFor(3))).toEqual({ status: 'no-route' })
  })

  it('reports no route for a stretch longer than any route may be', async () => {
    const answer = (degrees: number) =>
      respond(200, {
        trip: {
          legs: [
            {
              shape: encodePolyline(
                [
                  { lat: 0, lng: 0 },
                  { lat: 0, lng: degrees }
                ],
                6
              )
            }
          ]
        }
      })
    const twoPoints = { points: POINTS.slice(0, 2) }

    // About 1,890 km and 3,000 km along the equator; a route may have 2,000.
    expect((await run(answer(17), twoPoints)).status).toBe('ok')
    expect(await run(answer(27), twoPoints)).toEqual({ status: 'no-route' })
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
      throw new Error(`connect failed for ${ENDPOINT}?api_key=s3cret`)
    }) as unknown as LookupFetch
    const error = await failureOf(run(fetch, { apiKey: 's3cret' }))

    expect(error.code).toBe('network')
    expect(error.message).not.toContain('s3cret')
    expect(error.message).not.toContain(ENDPOINT)
  })

  it('keeps a key out of a failure message that spells it another way', async () => {
    // The key as another encoder writes it: the apostrophe escaped, the space
    // as %20. Neither form is one the client itself produced.
    const fetch = vi.fn(async () => {
      throw new Error(`connect failed for ${ENDPOINT}?api_key=it%27s%20mine`)
    }) as unknown as LookupFetch
    const error = await failureOf(run(fetch, { apiKey: "it's mine" }))

    expect(error.message).toBe(
      'Valhalla request failed: connect failed for [url]?api_key=[redacted]'
    )
  })

  it('keeps the endpoint out of a failure message that names it without the key', async () => {
    const fetch = vi.fn(async () => {
      throw new Error(`connect failed for ${ENDPOINT}`)
    }) as unknown as LookupFetch
    const error = await failureOf(run(fetch, { apiKey: 's3cret' }))

    expect(error.message).toBe(
      'Valhalla request failed: connect failed for [url]'
    )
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

  it.each([
    { description: 'fewer than two samples', samples: [5], interval: 30 },
    { description: 'no interval', samples: [5, 6], interval: 0 },
    { description: 'an interval under a metre', samples: [5, 6], interval: 0.5 }
  ])('returns nulls with $description', ({ samples, interval }) => {
    expect(
      mergeLegElevation(line, samples, interval).map((point) => point.elevation)
    ).toEqual([null, null, null])
  })

  // Points along the equator, by metres from the first.
  const at = (meters: number) => ({ lat: 0, lng: meters / 111_195 })
  const metersOf = (points: { lng: number }[]) =>
    points.map((point) => Math.round(point.lng * 111_195))

  it('adds no point for a sample within half an interval of a vertex', () => {
    // Samples sit at 0, 30, 60, 90 and the end: 30 and 90 are within 15 m of
    // the vertices at 40 and 100, 60 is not.
    const result = mergeLegElevation(
      [at(0), at(40), at(100)],
      [0, 10, 20, 30, 40],
      30
    )

    expect(metersOf(result)).toEqual([0, 40, 60, 100])
  })

  it('places the last sample at the end of the leg, not one interval on', () => {
    // Three samples for 100 m: the last belongs at 100 m, so the vertex at
    // 50 m lies between the samples at 30 m and 100 m.
    const result = mergeLegElevation([at(0), at(50), at(100)], [0, 10, 20], 30)

    expect(metersOf(result)).toEqual([0, 30, 50, 100])
    expect(result.map((point) => point.elevation)).toEqual([0, 10, 12.9, 20])
  })

  it('places every sample of a long straight leg in order', () => {
    const samples = Array.from({ length: 2_001 }, (_, i) => i % 7)
    const result = mergeLegElevation([at(0), at(60_000)], samples, 30)

    expect(result).toHaveLength(2_001)
    expect(result.map((point) => point.elevation)).toEqual(samples)
    expect(metersOf(result)).toEqual(samples.map((_, i) => i * 30))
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
    { description: 'exactly fill the leg', spare: 3, inserted: 3 },
    { description: 'are one too many for it', spare: 2, inserted: 0 }
  ])('keeps the sample points that $description', ({ spare, inserted }) => {
    // A cluster of vertices 1 cm apart, then one 130 m further on. Samples
    // every 30 m leave exactly three positions away from every vertex.
    const cluster = PLANNED_ROUTE_LIMITS.maxLegPoints - spare - 1
    const clusterEnd = (cluster - 1) * 0.01
    const vertices = [
      ...Array.from({ length: cluster }, (_, i) => ({
        lat: 0,
        lng: (i * 0.01) / 111_195
      })),
      { lat: 0, lng: (clusterEnd + 130) / 111_195 }
    ]
    const samples = Array.from(
      { length: Math.floor((clusterEnd + 130) / 30) + 2 },
      () => 10
    )

    expect(mergeLegElevation(vertices, samples, 30)).toHaveLength(
      vertices.length + inserted
    )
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
