import { decodeLeg, encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import {
  PLANNED_ROUTE_LIMITS,
  PlannedRouteDocument,
  PlannedRouteLeg
} from '@/lib/fitness/plannedRoute/types'

import {
  CreatePlannedRouteRequest,
  PlannedRouteDocumentSchema,
  RouteDirectionsRequest,
  UpdatePlannedRouteRequest
} from './requests'

// The real functions, with `decodeLeg` wrapped so a test can count how many
// legs the validator decoded.
vi.mock('@/lib/fitness/plannedRoute/geometry', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/fitness/plannedRoute/geometry')>()
  return { ...actual, decodeLeg: vi.fn(actual.decodeLeg) }
})

const straight = (
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  count = 2,
  elevation: number | null = 10
): PlannedRouteLeg =>
  encodeLeg(
    'straight',
    Array.from({ length: count }, (_, i) => {
      const t = i / (count - 1)
      return {
        lat: from.lat + (to.lat - from.lat) * t,
        lng: from.lng + (to.lng - from.lng) * t,
        elevation
      }
    })
  )

const A = { lat: 52.358, lng: 4.8686 }
const B = { lat: 52.3579, lng: 4.8813 }
const C = { lat: 52.355, lng: 4.901 }

const validDocument = (): PlannedRouteDocument => ({
  version: 1,
  waypoints: [A, B, C],
  legs: [straight(A, B), straight(B, C, 3, null)]
})

describe('PlannedRouteDocumentSchema', () => {
  it('accepts a valid document and strips unknown keys', () => {
    const parsed = PlannedRouteDocumentSchema.safeParse({
      ...validDocument(),
      extra: 'dropped',
      legs: validDocument().legs.map((leg) => ({ ...leg, color: 'red' }))
    })

    expect(parsed.success).toBe(true)
    expect(parsed.data).toEqual(validDocument())
  })

  it('refuses an over-long elevation array before it checks a single number', () => {
    const doc = validDocument()
    const elevation = Array.from(
      { length: PLANNED_ROUTE_LIMITS.maxLegPoints + 1 },
      () => 99_999
    )
    const parsed = PlannedRouteDocumentSchema.safeParse({
      ...doc,
      legs: [{ ...doc.legs[0], elevation }, doc.legs[1]]
    })

    // One issue for the array, none for the out-of-range numbers inside it.
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([
      ['legs', 0, 'elevation']
    ])
  })

  it('refuses more legs than a route can have before it checks any of them', () => {
    const parsed = PlannedRouteDocumentSchema.safeParse({
      ...validDocument(),
      legs: Array.from(
        { length: PLANNED_ROUTE_LIMITS.maxWaypoints },
        () => ({})
      )
    })

    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['legs']])
  })

  it('rounds elevation to 0.1 m', () => {
    const doc = validDocument()
    const parsed = PlannedRouteDocumentSchema.safeParse({
      ...doc,
      legs: [{ ...doc.legs[0], elevation: [10.123456789, 9.87] }, doc.legs[1]]
    })

    expect(parsed.data?.legs[0].elevation).toEqual([10.1, 9.9])
  })

  it.each([
    {
      description: 'a version other than 1',
      change: (doc: PlannedRouteDocument) => ({ ...doc, version: 2 })
    },
    {
      description: 'a single waypoint',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        waypoints: [A],
        legs: []
      })
    },
    {
      description: 'too many waypoints',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        waypoints: Array.from(
          { length: PLANNED_ROUTE_LIMITS.maxWaypoints + 1 },
          () => A
        ),
        legs: Array.from({ length: PLANNED_ROUTE_LIMITS.maxWaypoints }, () =>
          straight(A, B)
        )
      })
    },
    {
      description: 'a latitude out of range',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        waypoints: [{ lat: 91, lng: 0 }, B, C]
      })
    },
    {
      description: 'a longitude out of range',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        waypoints: [{ lat: 0, lng: -181 }, B, C]
      })
    },
    {
      description: 'an unknown leg kind',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        legs: [{ ...doc.legs[0], kind: 'freehand' }, doc.legs[1]]
      })
    },
    {
      description: 'an empty line',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        legs: [{ ...doc.legs[0], line: '' }, doc.legs[1]]
      })
    },
    {
      description: 'an elevation below the limit',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        legs: [{ ...doc.legs[0], elevation: [10, -32768] }, doc.legs[1]]
      })
    },
    {
      description: 'an elevation above the limit',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        legs: [{ ...doc.legs[0], elevation: [10, 9001] }, doc.legs[1]]
      })
    },
    {
      description: 'legs that do not match the waypoints',
      change: (doc: PlannedRouteDocument) => ({ ...doc, legs: [doc.legs[0]] })
    },
    {
      description: 'a line with a single point',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        legs: [{ ...straight(A, A), line: '_ibE_ibE' }, doc.legs[1]]
      })
    },
    {
      description: 'an elevation array of the wrong length',
      change: (doc: PlannedRouteDocument) => ({
        ...doc,
        legs: [{ ...doc.legs[0], elevation: [1, 2, 3] }, doc.legs[1]]
      })
    }
  ])('rejects $description', ({ change }) => {
    expect(
      PlannedRouteDocumentSchema.safeParse(change(validDocument())).success
    ).toBe(false)
  })

  it('stops decoding at the first leg that goes over the route cap', () => {
    const legs = [0, 1, 2, 3].map((i) =>
      straight(
        { lat: i * 0.1, lng: 0 },
        { lat: (i + 1) * 0.1, lng: 0 },
        PLANNED_ROUTE_LIMITS.maxLegPoints
      )
    )
    const waypoints = [0, 1, 2, 3, 4].map((i) => ({ lat: i * 0.1, lng: 0 }))
    vi.mocked(decodeLeg).mockClear()

    expect(
      PlannedRouteDocumentSchema.safeParse({ version: 1, waypoints, legs })
        .success
    ).toBe(false)
    // Two full legs fit; the third is decoded against the 10,000 points left
    // and fails, and the fourth is never decoded.
    expect(decodeLeg).toHaveBeenCalledTimes(3)
    expect(decodeLeg).toHaveBeenLastCalledWith(
      legs[2],
      PLANNED_ROUTE_LIMITS.maxRoutePoints -
        2 * PLANNED_ROUTE_LIMITS.maxLegPoints
    )
  })

  it('accepts a route with exactly as many points as the route cap', () => {
    const counts = [
      PLANNED_ROUTE_LIMITS.maxLegPoints,
      PLANNED_ROUTE_LIMITS.maxLegPoints,
      PLANNED_ROUTE_LIMITS.maxRoutePoints -
        2 * PLANNED_ROUTE_LIMITS.maxLegPoints
    ]
    const legs = counts.map((count, i) =>
      straight({ lat: i * 0.1, lng: 0 }, { lat: (i + 1) * 0.1, lng: 0 }, count)
    )
    const waypoints = [0, 1, 2, 3].map((i) => ({ lat: i * 0.1, lng: 0 }))

    expect(
      PlannedRouteDocumentSchema.safeParse({ version: 1, waypoints, legs })
        .success
    ).toBe(true)
  })

  it('rejects a padded line longer than a leg within the point cap can be', () => {
    // Seven characters for each zero where an encoder writes one: 18,000
    // points, under the leg cap, in a line only the length limit refuses.
    const points = 18_000
    const line = '______?______?'.repeat(points)
    const origin = { lat: 0, lng: 0 }
    const padded = (leg: PlannedRouteLeg) => ({
      version: 1,
      waypoints: [origin, origin],
      legs: [leg]
    })

    expect(decodeLeg({ kind: 'file', line, elevation: null })).toHaveLength(
      points
    )
    expect(
      PlannedRouteDocumentSchema.safeParse(
        padded({ kind: 'file', line, elevation: null })
      ).success
    ).toBe(false)
  })

  it('rejects a route longer than the distance cap', () => {
    const from = { lat: 0, lng: 0 }
    const to = { lat: 0, lng: 20 }

    expect(
      PlannedRouteDocumentSchema.safeParse({
        version: 1,
        waypoints: [from, to],
        legs: [straight(from, to)]
      }).success
    ).toBe(false)
  })
})

describe('CreatePlannedRouteRequest', () => {
  const body = {
    name: '  Sunday loop ',
    description: 'Flat and fast',
    sport: 'ride',
    route: validDocument()
  }

  it('trims the name and keeps the description', () => {
    const parsed = CreatePlannedRouteRequest.safeParse(body)

    expect(parsed.success).toBe(true)
    expect(parsed.data).toMatchObject({
      name: 'Sunday loop',
      description: 'Flat and fast',
      sport: 'ride'
    })
  })

  it.each([
    { field: 'name', value: 'Loop\u0000' },
    { field: 'description', value: 'Flat\u0000and fast' }
  ])(
    'refuses a NUL character in the $field, which PostgreSQL cannot store',
    ({ field, value }) => {
      expect(
        CreatePlannedRouteRequest.safeParse({ ...body, [field]: value }).success
      ).toBe(false)
      expect(
        UpdatePlannedRouteRequest.safeParse({ [field]: value }).success
      ).toBe(false)
    }
  )

  it('turns an empty description into null', () => {
    const parsed = CreatePlannedRouteRequest.safeParse({
      ...body,
      description: '  '
    })

    expect(parsed.data?.description).toBeNull()
  })

  it.each([
    { description: 'a whitespace-only name', change: { name: '   ' } },
    {
      description: 'a name over 255 characters',
      change: { name: 'a'.repeat(256) }
    },
    {
      description: 'a description over 2000 characters',
      change: { description: 'a'.repeat(2001) }
    },
    {
      description: 'a sport the planner lacks',
      change: { sport: 'virtual_ride' }
    },
    { description: 'a missing route', change: { route: undefined } }
  ])('rejects $description', ({ change }) => {
    expect(
      CreatePlannedRouteRequest.safeParse({ ...body, ...change }).success
    ).toBe(false)
  })
})

describe('UpdatePlannedRouteRequest', () => {
  it('keeps absent keys absent', () => {
    const parsed = UpdatePlannedRouteRequest.safeParse({ name: 'Renamed' })

    expect(parsed.data).toEqual({ name: 'Renamed' })
    expect(parsed.data && 'description' in parsed.data).toBe(false)
  })

  it('clears the description with null', () => {
    const parsed = UpdatePlannedRouteRequest.safeParse({ description: null })

    expect(parsed.data).toEqual({ description: null })
  })

  it('rejects an invalid route document', () => {
    expect(
      UpdatePlannedRouteRequest.safeParse({
        route: { ...validDocument(), legs: [] }
      }).success
    ).toBe(false)
  })
})

describe('RouteDirectionsRequest', () => {
  it('accepts between 2 and 20 points', () => {
    expect(
      RouteDirectionsRequest.safeParse({ sport: 'run', points: [A, B] }).success
    ).toBe(true)
    expect(
      RouteDirectionsRequest.safeParse({
        sport: 'run',
        points: Array.from({ length: 20 }, () => A)
      }).success
    ).toBe(true)
  })

  it.each([
    { description: 'one point', points: [A] },
    { description: '21 points', points: Array.from({ length: 21 }, () => A) },
    { description: 'a point out of range', points: [A, { lat: 100, lng: 0 }] }
  ])('rejects $description', ({ points }) => {
    expect(
      RouteDirectionsRequest.safeParse({ sport: 'run', points }).success
    ).toBe(false)
  })
})
