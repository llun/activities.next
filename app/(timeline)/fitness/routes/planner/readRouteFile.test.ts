/** @vitest-environment jsdom */
import {
  ROUTE_FILE_MAX_BYTES,
  RouteFileError,
  buildRouteFromFile,
  getRouteFileErrorMessage,
  parseRouteFile,
  readRouteFile
} from '@/app/(timeline)/fitness/routes/planner/readRouteFile'
import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import { PLANNED_ROUTE_LIMITS } from '@/lib/fitness/plannedRoute/types'

const gpx = (body: string, attributes = '') =>
  `<?xml version="1.0"?><gpx version="1.1" ${attributes}>${body}</gpx>`

const trkpt = (
  lat: number | string,
  lon: number | string,
  ele?: number | string
) =>
  `<trkpt lat="${lat}" lon="${lon}">${ele === undefined ? '' : `<ele>${ele}</ele>`}</trkpt>`

describe('parseRouteFile', () => {
  it('reads a GPX track with elevation and a name', () => {
    const result = parseRouteFile(
      gpx(
        `<metadata><name>Meta</name></metadata><trk><name>  Morning loop </name><trkseg>${trkpt(1, 2, 10)}${trkpt(1.001, 2.001, 12.5)}</trkseg><trkseg>${trkpt(1.002, 2.002, 14)}</trkseg></trk>`
      ),
      'ride.GPX'
    )
    expect(result).toEqual({
      ok: true,
      name: 'Morning loop',
      points: [
        { lat: 1, lng: 2, elevation: 10 },
        { lat: 1.001, lng: 2.001, elevation: 12.5 },
        { lat: 1.002, lng: 2.002, elevation: 14 }
      ]
    })
  })

  it('falls back to route points and the metadata name', () => {
    const result = parseRouteFile(
      gpx(
        `<metadata><name>Meta</name></metadata><rte><name>Route</name><rtept lat="1" lon="2"/><rtept lat="1.01" lon="2"/></rte>`
      ),
      'a.gpx'
    )
    expect(result).toEqual({
      ok: true,
      name: 'Meta',
      points: [
        { lat: 1, lng: 2, elevation: null },
        { lat: 1.01, lng: 2, elevation: null }
      ]
    })
  })

  it('uses the route name when nothing else names the file', () => {
    const result = parseRouteFile(
      gpx(
        `<rte><name>Route</name><rtept lat="1" lon="2"/><rtept lat="1.01" lon="2"/></rte>`
      ),
      'a.gpx'
    )
    expect(result.ok && result.name).toBe('Route')
  })

  it('decodes entities in a name', () => {
    const result = parseRouteFile(
      gpx(
        `<trk><name>Ring &amp; dunes&#33;</name><trkseg>${trkpt(1, 2)}${trkpt(1.01, 2)}</trkseg></trk>`
      ),
      'a.gpx'
    )
    expect(result.ok && result.name).toBe('Ring & dunes!')
  })

  it('reads elements under a namespace prefix', () => {
    const result = parseRouteFile(
      `<g:gpx xmlns:g="http://www.topografix.com/GPX/1/1"><g:trk><g:name>Prefixed</g:name><g:trkseg><g:trkpt lat="1" lon="2"><g:ele>4</g:ele></g:trkpt><g:trkpt lat="1.01" lon="2"/></g:trkseg></g:trk></g:gpx>`,
      'a.gpx'
    )
    expect(result).toEqual({
      ok: true,
      name: 'Prefixed',
      points: [
        { lat: 1, lng: 2, elevation: 4 },
        { lat: 1.01, lng: 2, elevation: null }
      ]
    })
  })

  it('parses without the DOM', () => {
    const domParser = vi.spyOn(globalThis, 'DOMParser')
    const result = parseRouteFile(
      gpx(`<trk><trkseg>${trkpt(1, 2)}${trkpt(1.01, 2)}</trkseg></trk>`),
      'a.gpx'
    )
    expect(result.ok).toBe(true)
    expect(domParser).not.toHaveBeenCalled()
    domParser.mockRestore()
  })

  it('reads a GPX that declares a default namespace', () => {
    const result = parseRouteFile(
      gpx(
        `<trk><trkseg>${trkpt(1, 2)}${trkpt(1.01, 2)}</trkseg></trk>`,
        'xmlns="http://www.topografix.com/GPX/1/1"'
      ),
      'a.gpx'
    )
    expect(result.ok && result.points).toHaveLength(2)
  })

  it('reads a TCX course', () => {
    const tcx = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Courses><Course><Name>Hill</Name><Track>
      <Trackpoint><Position><LatitudeDegrees>1</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position><AltitudeMeters>5</AltitudeMeters></Trackpoint>
      <Trackpoint><Time>2024-01-01T00:00:00Z</Time></Trackpoint>
      <Trackpoint><Position><LatitudeDegrees>1.01</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position></Trackpoint>
    </Track></Course></Courses></TrainingCenterDatabase>`
    expect(parseRouteFile(tcx, 'hill.tcx')).toEqual({
      ok: true,
      name: 'Hill',
      points: [
        { lat: 1, lng: 2, elevation: 5 },
        { lat: 1.01, lng: 2, elevation: null }
      ]
    })
  })

  it('reads a TCX activity without a name', () => {
    const tcx = `<TrainingCenterDatabase><Activities><Activity><Lap><Track>
      <Trackpoint><Position><LatitudeDegrees>1</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position></Trackpoint>
      <Trackpoint><Position><LatitudeDegrees>1.01</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position></Trackpoint>
    </Track></Lap></Activity></Activities></TrainingCenterDatabase>`
    const result = parseRouteFile(tcx, 'a.tcx')
    expect(result.ok && result.name).toBeNull()
    expect(result.ok && result.points).toHaveLength(2)
  })

  it.each<{
    description: string
    text: string
    name: string
    error: RouteFileError
  }>([
    {
      description: 'malformed XML',
      text: '<gpx><trk>',
      name: 'a.gpx',
      error: 'unreadable'
    },
    {
      description: 'a wrong extension',
      text: gpx(''),
      name: 'a.fit',
      error: 'unsupported'
    },
    {
      description: 'no extension',
      text: gpx(''),
      name: 'gpx',
      error: 'unsupported'
    },
    {
      description: 'no points',
      text: gpx('<trk><trkseg/></trk>'),
      name: 'a.gpx',
      error: 'no-track'
    },
    {
      description: 'a single point',
      text: gpx(`<trk><trkseg>${trkpt(1, 2)}</trkseg></trk>`),
      name: 'a.gpx',
      error: 'no-track'
    },
    {
      description: 'a route longer than the limit',
      text: gpx(
        `<trk><trkseg>${trkpt(0, 0)}${trkpt(0, 90)}${trkpt(0, 180)}${trkpt(0, 90)}</trkseg></trk>`
      ),
      name: 'a.gpx',
      error: 'too-long'
    }
  ])('rejects $description', ({ text, name, error }) => {
    expect(parseRouteFile(text, name)).toEqual({ ok: false, error })
  })

  it('drops off-globe, non-finite and duplicate points', () => {
    const result = parseRouteFile(
      gpx(
        `<trk><trkseg>${trkpt(1, 2)}${trkpt(1, 2)}${trkpt(91, 2)}${trkpt(1, 181)}${trkpt('x', 2)}<trkpt lat="1"/>${trkpt(1.01, 2)}</trkseg></trk>`
      ),
      'a.gpx'
    )
    expect(result.ok && result.points.map((p) => p.lat)).toEqual([1, 1.01])
  })

  it.each([
    { description: 'below the minimum', ele: -501 },
    { description: 'above the maximum', ele: 9001 },
    { description: 'not a number', ele: 'high' }
  ])('nulls an elevation $description', ({ ele }) => {
    const result = parseRouteFile(
      gpx(
        `<trk><trkseg>${trkpt(1, 2, ele)}${trkpt(1.01, 2, 3)}</trkseg></trk>`
      ),
      'a.gpx'
    )
    expect(result.ok && result.points[0].elevation).toBeNull()
    expect(result.ok && result.points[1].elevation).toBe(3)
  })

  it('cuts a long name to 255 characters and nulls an empty one', () => {
    const body = `${trkpt(1, 2)}${trkpt(1.01, 2)}`
    const long = parseRouteFile(
      gpx(`<trk><name>${'a'.repeat(300)}</name><trkseg>${body}</trkseg></trk>`),
      'a.gpx'
    )
    expect(long.ok && long.name).toHaveLength(255)
    const empty = parseRouteFile(
      gpx(`<trk><name>   </name><trkseg>${body}</trkseg></trk>`),
      'a.gpx'
    )
    expect(empty.ok && empty.name).toBeNull()
  })

  it('simplifies a track with more points than the limit', () => {
    const count = PLANNED_ROUTE_LIMITS.maxRoutePoints + 500
    const points = Array.from({ length: count }, (_, i) =>
      trkpt((i * 0.00001).toFixed(5), (i % 2) * 0.00001)
    ).join('')
    const result = parseRouteFile(
      gpx(`<trk><trkseg>${points}</trkseg></trk>`),
      'a.gpx'
    )
    expect(result.ok).toBe(true)
    expect(
      result.ok && result.points.length <= PLANNED_ROUTE_LIMITS.maxRoutePoints
    ).toBe(true)
  })

  it('leaves room for the points the stretches of a long track repeat', () => {
    // A winding track of exactly the point limit: 10 m steps that turn up to
    // about 115 degrees each, from a fixed seed.
    let seed = 1
    const random = () =>
      (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647
    let lat = 0
    let lng = 0
    let heading = 0
    const points: string[] = []
    while (points.length < PLANNED_ROUTE_LIMITS.maxRoutePoints) {
      points.push(trkpt(lat.toFixed(6), lng.toFixed(6)))
      heading += (random() - 0.5) * 4
      lat += (Math.cos(heading) * 10) / 110_540
      lng += (Math.sin(heading) * 10) / 111_320
    }
    const result = parseRouteFile(
      gpx(`<trk><trkseg>${points.join('')}</trkseg></trk>`),
      'a.gpx'
    )
    if (!result.ok) throw new Error(result.error)
    // Simplified, but not to a handful of points.
    expect(result.points.length).toBeGreaterThan(40_000)

    const { route, files } = buildRouteFromFile(result.points, 'ride', 'up')
    expect(route.legs.length).toBeGreaterThan(1)
    const stored = [...files.values()].reduce(
      (sum, slice) => sum + slice.length,
      0
    )
    expect(stored).toBeLessThanOrEqual(PLANNED_ROUTE_LIMITS.maxRoutePoints)
  })
})

describe('readRouteFile', () => {
  const fileLike = (props: Partial<File>) => props as File

  it('rejects a large file without reading it', async () => {
    const text = vi.fn()
    const result = await readRouteFile(
      fileLike({ size: ROUTE_FILE_MAX_BYTES + 1, name: 'a.gpx', text })
    )
    expect(result).toEqual({ ok: false, error: 'too-large' })
    expect(text).not.toHaveBeenCalled()
  })

  it('parses the text of a file', async () => {
    const body = gpx(
      `<trk><trkseg>${trkpt(1, 2)}${trkpt(1.01, 2)}</trkseg></trk>`
    )
    const result = await readRouteFile(
      fileLike({ size: body.length, name: 'a.gpx', text: async () => body })
    )
    expect(result.ok).toBe(true)
  })

  it('reports an unreadable file', async () => {
    const result = await readRouteFile(
      fileLike({
        size: 1,
        name: 'a.gpx',
        text: async () => {
          throw new Error('denied')
        }
      })
    )
    expect(result).toEqual({ ok: false, error: 'unreadable' })
  })
})

describe('buildRouteFromFile', () => {
  // Vertices every 30 m along a meridian.
  const line = (meters: number) =>
    Array.from({ length: Math.round(meters / 30) + 1 }, (_, i) => ({
      lat: (i * 30) / 110_540,
      lng: 0,
      elevation: i
    }))

  it('joins the leg slices back into the original points', () => {
    const points = line(30_000)
    const { route, files } = buildRouteFromFile(points, 'ride', 'up')
    const rebuilt = route.legs.flatMap((leg, index) => {
      expect(leg.kind).toBe('file')
      const slice = files.get((leg as { id: string }).id)!
      return index === 0 ? slice : slice.slice(1)
    })
    expect(rebuilt).toEqual(points)
  })

  it('shares boundary vertices and puts waypoints on them', () => {
    const { route, files } = buildRouteFromFile(line(30_000), 'run', 'up')
    expect(route.sport).toBe('run')
    expect(route.legs).toHaveLength(route.points.length - 1)
    route.legs.forEach((leg, index) => {
      const slice = files.get((leg as { id: string }).id)!
      expect((leg as { id: string }).id).toBe(`up-${index}`)
      expect(slice[0]).toMatchObject(route.points[index])
      expect(slice[slice.length - 1]).toMatchObject(route.points[index + 1])
    })
  })

  it('gives a 30 km line about 15 legs', () => {
    const { route } = buildRouteFromFile(line(30_000), 'ride', 'up')
    expect(route.legs.length).toBeGreaterThanOrEqual(14)
    expect(route.legs.length).toBeLessThanOrEqual(16)
  })

  it('keeps the last waypoint at least half a spacing from the end', () => {
    // A waypoint every 2 km would put one 500 m from the end.
    const points = line(28_500)
    const { route } = buildRouteFromFile(points, 'ride', 'up')
    const beforeEnd = route.points[route.points.length - 2]
    expect(
      haversineMeters(beforeEnd, points[points.length - 1])
    ).toBeGreaterThanOrEqual(1000)
  })

  it('makes a short line a single leg', () => {
    const { route, files } = buildRouteFromFile(line(900), 'ride', 'up')
    expect(route.legs).toHaveLength(1)
    expect(files.size).toBe(1)
  })

  it('scales the spacing so a long route stays under twenty legs', () => {
    const { route } = buildRouteFromFile(line(300_000), 'ride', 'up')
    expect(route.legs.length).toBeLessThanOrEqual(21)
  })

  it('splits a leg that would exceed the point limit', () => {
    const count = PLANNED_ROUTE_LIMITS.maxLegPoints * 2 + 10
    // 4 cm apart: 1.6 km in all, so distance alone gives one leg.
    const points = Array.from({ length: count }, (_, i) => ({
      lat: (i * 0.04) / 110_540,
      lng: 0,
      elevation: null
    }))
    const { route, files } = buildRouteFromFile(points, 'ride', 'up')
    expect(route.legs.length).toBeGreaterThan(1)
    for (const slice of files.values()) {
      expect(slice.length).toBeLessThanOrEqual(
        PLANNED_ROUTE_LIMITS.maxLegPoints
      )
    }
  })
})

describe('getRouteFileErrorMessage', () => {
  it.each<{ error: RouteFileError; message: string }>([
    { error: 'too-large', message: 'This file is larger than 20 MB.' },
    {
      error: 'unsupported',
      message: 'Only GPX and TCX files can be uploaded.'
    },
    { error: 'unreadable', message: 'This file could not be read.' },
    { error: 'no-track', message: 'This file has no route in it.' },
    { error: 'too-long', message: 'This route is longer than 2,000 km.' }
  ])('describes $error', ({ error, message }) => {
    expect(getRouteFileErrorMessage(error)).toBe(message)
  })
})
