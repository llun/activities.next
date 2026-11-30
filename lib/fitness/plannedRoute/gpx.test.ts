import { XMLParser } from 'fast-xml-parser'

import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import {
  buildPlannedRouteGpx,
  getPlannedRouteGpxFileName
} from '@/lib/fitness/plannedRoute/gpx'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

const doc: PlannedRouteDocument = {
  version: 1,
  waypoints: [],
  legs: [
    encodeLeg('snapped', [
      { lat: 1, lng: 2, elevation: 10.04 },
      { lat: 1.5, lng: 2.5, elevation: 12 }
    ]),
    encodeLeg('straight', [
      { lat: 1.5, lng: 2.5, elevation: null },
      { lat: 2, lng: 3, elevation: null }
    ])
  ]
}

const parse = (xml: string) =>
  new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(xml)

describe('buildPlannedRouteGpx', () => {
  it('writes one track segment holding every route point once', () => {
    const gpx = parse(
      buildPlannedRouteGpx({ name: 'Loop', sport: 'ride', doc })
    ).gpx
    expect(gpx['@_version']).toBe('1.1')
    expect(gpx.trk.name).toBe('Loop')
    expect(gpx.trk.type).toBe('ride')
    expect(gpx.metadata).toBeUndefined()
    const points = gpx.trk.trkseg.trkpt
    expect(points).toHaveLength(3)
    expect(points[0]['@_lat']).toBe('1.000000')
    expect(points[0]['@_lon']).toBe('2.000000')
    expect(points[0].ele).toBe('10.0')
  })

  it('writes elevation only where known', () => {
    const points = parse(buildPlannedRouteGpx({ name: 'Loop', doc })).gpx.trk
      .trkseg.trkpt
    expect(points.map((point: { ele?: string }) => point.ele)).toEqual([
      '10.0',
      '12.0',
      undefined
    ])
  })

  it('writes metadata only with a description', () => {
    const gpx = parse(
      buildPlannedRouteGpx({ name: 'Loop', description: 'Hills', doc })
    ).gpx
    expect(gpx.metadata.desc).toBe('Hills')
    expect(gpx.metadata.name).toBe('Loop')
  })

  it('escapes markup characters in text', () => {
    const xml = buildPlannedRouteGpx({ name: `<a>&"'`, doc })
    expect(xml).toContain('&lt;a&gt;&amp;&quot;&apos;')
    expect(parse(xml).gpx.trk.name).toBe(`<a>&"'`)
  })

  it('removes characters illegal in XML', () => {
    const xml = buildPlannedRouteGpx({ name: 'a\u0000b\u0001c\td￿e', doc })
    expect(parse(xml).gpx.trk.name).toBe('abc\tde')
  })
})

describe('buildPlannedRouteGpx text', () => {
  it('removes a lone surrogate and keeps a whole astral character', () => {
    const xml = buildPlannedRouteGpx({
      name: 'a\ud800b\u{1f6b4}c',
      doc: { version: 1, waypoints: [], legs: [] }
    })

    expect(xml).toContain('<name>ab\u{1f6b4}c</name>')
  })
})

describe('getPlannedRouteGpxFileName', () => {
  it.each([
    {
      description: 'lowercases and hyphenates',
      name: 'Sunday Loop!',
      out: 'sunday-loop.gpx'
    },
    { description: 'trims hyphens', name: '--Hi--', out: 'hi.gpx' },
    { description: 'falls back to route', name: '日本語', out: 'route.gpx' },
    {
      description: 'caps at 80 characters',
      name: 'a'.repeat(100),
      out: `${'a'.repeat(80)}.gpx`
    }
  ])('$description', ({ name, out }) => {
    expect(getPlannedRouteGpxFileName(name)).toBe(out)
  })
})
