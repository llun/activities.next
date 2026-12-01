import {
  PlannerGeometry,
  SnapEntry,
  buildRouteDocument,
  getDisplayPoints,
  getMissingSnapRuns,
  getSnapKey,
  loadRouteDocument,
  resolveLegs,
  splitLegPoints
} from '@/app/(timeline)/fitness/routes/planner/plannerLegs'
import type {
  PlannerLeg,
  PlannerRoute
} from '@/app/(timeline)/fitness/routes/planner/plannerState'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import type { PlannedRoutePoint } from '@/lib/fitness/plannedRoute/types'

const wp = (n: number) => ({ lat: n / 100, lng: n / 100 })
const ep = (n: number): PlannedRoutePoint => ({ ...wp(n), elevation: null })
const line = (...ns: number[]): PlannedRoutePoint[] =>
  ns.map((n) => ({ ...wp(n), elevation: n }))

const snapped: PlannerLeg = { kind: 'snapped' }

const route = (count: number, legs?: PlannerLeg[]): PlannerRoute => ({
  sport: 'ride',
  points: Array.from({ length: count }, (_, i) => wp(i)),
  legs: legs ?? Array.from({ length: count - 1 }, () => snapped)
})

const geometry = (
  snaps: [string, SnapEntry][] = [],
  files: [string, PlannedRoutePoint[]][] = []
): PlannerGeometry => ({ snaps: new Map(snaps), files: new Map(files) })

const keyOf = (r: PlannerRoute, i: number) =>
  getSnapKey(r.sport, r.points[i], r.points[i + 1])

describe('getSnapKey', () => {
  it('formats the sport and both ends with six decimals', () => {
    expect(
      getSnapKey('run', { lat: 1.5, lng: -2 }, { lat: 3.1234567, lng: 4 })
    ).toBe('run|1.500000,-2.000000|3.123457,4.000000')
  })
})

describe('resolveLegs', () => {
  it('resolves every kind of leg', () => {
    const r = route(5, [
      snapped,
      snapped,
      snapped,
      { kind: 'file', id: 'f', reversed: true }
    ])
    const ready = line(0, 5, 1)
    const resolved = resolveLegs(
      r,
      geometry(
        [
          [keyOf(r, 0), { status: 'ready', points: ready }],
          [keyOf(r, 1), { status: 'failed', reason: 'no-route' }]
        ],
        [['f', line(3, 7, 4)]]
      )
    )
    expect(resolved[0]).toEqual({ state: 'ready', points: ready })
    expect(resolved[1]).toEqual({ state: 'failed', points: [ep(1), ep(2)] })
    expect(resolved[2]).toEqual({ state: 'pending', points: [ep(2), ep(3)] })
    expect(resolved[3]).toEqual({ state: 'file', points: line(4, 7, 3) })
  })

  it('does not mutate the stored file points when reversing', () => {
    const stored = line(3, 7, 4)
    const r = route(2, [{ kind: 'file', id: 'f', reversed: true }])
    resolveLegs(r, geometry([], [['f', stored]]))
    expect(stored).toEqual(line(3, 7, 4))
  })

  it('draws a straight leg between its end points', () => {
    const r = route(2, [{ kind: 'straight' }])
    expect(resolveLegs(r, geometry())).toEqual([
      { state: 'straight', points: [ep(0), ep(1)] }
    ])
  })

  it('treats a missing file id as straight', () => {
    const r = route(2, [{ kind: 'file', id: 'gone', reversed: false }])
    expect(resolveLegs(r, geometry())).toEqual([
      { state: 'straight', points: [ep(0), ep(1)] }
    ])
  })

  it('looks the snap up by the route sport', () => {
    const r = route(2)
    const entry: SnapEntry = { status: 'ready', points: line(0, 1) }
    const resolved = resolveLegs(
      { ...r, sport: 'run' },
      geometry([[keyOf(r, 0), entry]])
    )
    expect(resolved[0].state).toBe('pending')
  })
})

describe('getMissingSnapRuns', () => {
  it('groups consecutive missing snapped legs into one run', () => {
    const r = route(4)
    expect(getMissingSnapRuns(r, geometry(), new Set())).toEqual([
      { points: r.points, keys: [0, 1, 2].map((i) => keyOf(r, i)) }
    ])
  })

  it('breaks runs at cached, in-flight, straight and file legs', () => {
    const r = route(6, [
      snapped,
      snapped,
      { kind: 'straight' },
      snapped,
      { kind: 'file', id: 'f', reversed: false }
    ])
    const runs = getMissingSnapRuns(
      r,
      geometry([[keyOf(r, 0), { status: 'ready', points: line(0, 1) }]]),
      new Set([keyOf(r, 3)])
    )
    expect(runs).toEqual([
      { points: [r.points[1], r.points[2]], keys: [keyOf(r, 1)] }
    ])
  })

  it('splits long stretches into runs that share a boundary point', () => {
    const r = route(6)
    const runs = getMissingSnapRuns(r, geometry(), new Set(), 3)
    expect(runs.map((run) => run.points.length)).toEqual([3, 3, 2])
    expect(runs[1].points[0]).toEqual(runs[0].points[2])
    expect(runs.flatMap((run) => run.keys)).toEqual(
      [0, 1, 2, 3, 4].map((i) => keyOf(r, i))
    )
  })

  it('treats a failed entry as already looked up', () => {
    const r = route(2)
    expect(
      getMissingSnapRuns(
        r,
        geometry([[keyOf(r, 0), { status: 'failed', reason: 'unavailable' }]]),
        new Set()
      )
    ).toEqual([])
  })
})

describe('getDisplayPoints', () => {
  it('draws markers on the drawn line, falling back to the waypoint', () => {
    const r = route(4, [snapped, snapped, snapped])
    const resolved = [
      { state: 'ready' as const, points: line(10, 11) },
      { state: 'pending' as const, points: [ep(1), ep(2)] },
      { state: 'file' as const, points: line(20, 21) }
    ]
    expect(getDisplayPoints(r, resolved)).toEqual([
      line(10)[0],
      line(11)[0], // leg 1 is pending, so the incoming leg 0 is used
      line(20)[0],
      line(21)[0]
    ])
  })

  it('uses the waypoint when no neighbour leg is drawn', () => {
    const r = route(2)
    expect(
      getDisplayPoints(r, [{ state: 'failed', points: [ep(0), ep(1)] }])
    ).toEqual(r.points)
  })

  it('returns an empty list for an empty route', () => {
    expect(getDisplayPoints(route(0), [])).toEqual([])
  })
})

describe('buildRouteDocument and loadRouteDocument', () => {
  const r = route(4, [
    snapped,
    { kind: 'straight' },
    { kind: 'file', id: 'f', reversed: false }
  ])
  const geo = geometry(
    [[keyOf(r, 0), { status: 'ready', points: line(0, 5, 1) }]],
    [['f', line(2, 8, 3)]]
  )

  it('returns null for fewer than two points or a pending leg', () => {
    expect(buildRouteDocument(route(1), [])).toBeNull()
    const pending = route(2)
    expect(
      buildRouteDocument(pending, resolveLegs(pending, geometry()))
    ).toBeNull()
  })

  it('encodes ready, straight and file legs with their kinds', () => {
    const doc = buildRouteDocument(r, resolveLegs(r, geo))
    expect(doc?.version).toBe(1)
    expect(doc?.waypoints).toEqual(r.points)
    expect(doc?.legs.map((leg) => leg.kind)).toEqual([
      'snapped',
      'straight',
      'file'
    ])
  })

  it('saves a failed leg as straight', () => {
    const one = route(2)
    const doc = buildRouteDocument(
      one,
      resolveLegs(
        one,
        geometry([[keyOf(one, 0), { status: 'failed', reason: 'no-route' }]])
      )
    )
    expect(doc?.legs[0].kind).toBe('straight')
  })

  it('round trips to the same resolved points', () => {
    const resolved = resolveLegs(r, geo)
    const doc = buildRouteDocument(r, resolved)!
    const loaded = loadRouteDocument(doc, 'ride')!
    expect(loaded.route.points).toEqual(r.points)
    expect(loaded.route.legs).toEqual([
      snapped,
      { kind: 'straight' },
      { kind: 'file', id: 'saved-2', reversed: false }
    ])
    expect(
      resolveLegs(loaded.route, {
        snaps: loaded.snaps,
        files: loaded.files
      })
    ).toEqual(
      resolved.map((leg, i) =>
        i === 1 ? { ...leg, points: [ep(1), ep(2)] } : leg
      )
    )
  })

  it('rejects a document whose legs do not match the waypoints', () => {
    const doc = buildRouteDocument(r, resolveLegs(r, geo))!
    expect(
      loadRouteDocument({ ...doc, legs: doc.legs.slice(1) }, 'ride')
    ).toBeNull()
    expect(
      loadRouteDocument({ version: 1, waypoints: [wp(0)], legs: [] }, 'ride')
    ).toBeNull()
  })

  it('rejects a document with an undecodable leg', () => {
    const doc = buildRouteDocument(r, resolveLegs(r, geo))!
    const bad = {
      ...doc,
      legs: [{ ...doc.legs[0], elevation: [1] }, ...doc.legs.slice(1)]
    }
    expect(loadRouteDocument(bad, 'ride')).toBeNull()
    expect(
      loadRouteDocument(
        {
          ...doc,
          legs: [
            encodeLeg('snapped', line(0, 1)),
            { ...doc.legs[1], line: '' },
            doc.legs[2]
          ]
        },
        'ride'
      )
    ).toBeNull()
  })
})

describe('splitLegPoints', () => {
  it('splits at the vertex nearest to the point, sharing it', () => {
    const points = line(0, 1, 2, 3, 4)
    const { before, after } = splitLegPoints(points, wp(3))
    expect(before).toEqual(line(0, 1, 2, 3))
    expect(after).toEqual(line(3, 4))
  })

  it('never splits at the first or last vertex', () => {
    const points = line(0, 1, 2, 3)
    expect(splitLegPoints(points, wp(0)).before).toEqual(line(0, 1))
    expect(splitLegPoints(points, wp(9)).after).toEqual(line(2, 3))
  })

  it('splits a two point leg at the point itself with no elevation', () => {
    const { before, after } = splitLegPoints(line(0, 4), wp(2))
    expect(before).toEqual([line(0)[0], ep(2)])
    expect(after).toEqual([ep(2), line(4)[0]])
  })
})
