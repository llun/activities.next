/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type {
  PlannedRouteMapLine,
  PlannedRouteMapMarker
} from '@/lib/components/fitness/plannedRouteMapTypes'
import {
  ROUTE_DASH_PATTERN,
  ROUTE_LINE_COLOR
} from '@/lib/components/fitness/routeLineStyle'
import type { GlProviderOptions } from '@/lib/utils/mapProvider'

import {
  PLANNED_ROUTE_MAP_LOAD_TIMEOUT_MS,
  PlannedRouteMap
} from './PlannedRouteMap'

type Handler = (event?: unknown) => void

interface FakeMarker {
  options: { element: HTMLElement; draggable?: boolean }
  lngLat: [number, number] | null
  handlers: Record<string, () => void>
  addedTo: unknown
  remove: ReturnType<typeof vi.fn>
}

const createFakeGl = ({
  autoLoad = true,
  addSourceThrows = false
}: { autoLoad?: boolean; addSourceThrows?: boolean } = {}) => {
  const handlers: Record<string, Handler> = {}
  const source = { setData: vi.fn() }
  const state = { zoom: 10 }
  const attributionEl = document.createElement('details')
  attributionEl.className =
    'maplibregl-ctrl maplibregl-ctrl-attrib maplibregl-compact maplibregl-compact-show'
  let mapContainer: HTMLElement | null = null
  const map = {
    on: vi.fn((event: string, callback: Handler) => {
      handlers[event] = callback
    }),
    remove: vi.fn(),
    resize: vi.fn(),
    addControl: vi.fn(() => mapContainer?.appendChild(attributionEl)),
    addSource: vi.fn(() => {
      if (addSourceThrows) throw new Error('addSource failed')
    }),
    addLayer: vi.fn(),
    getSource: vi.fn(() => source),
    getZoom: vi.fn(() => state.zoom),
    easeTo: vi.fn(),
    fitBounds: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn()
  }
  const Map = vi.fn(function MapCtor(options: { container: HTMLElement }) {
    mapContainer = options.container
    if (autoLoad) Promise.resolve().then(() => handlers.load?.())
    return map
  })
  const markers: FakeMarker[] = []
  const Marker = vi.fn(function MarkerCtor(options: FakeMarker['options']) {
    const marker = {
      options,
      lngLat: null as [number, number] | null,
      handlers: {} as Record<string, () => void>,
      addedTo: null as unknown,
      remove: vi.fn(),
      setLngLat(lngLat: [number, number]) {
        marker.lngLat = lngLat
        return marker
      },
      addTo(target: unknown) {
        marker.addedTo = target
        return marker
      },
      on(event: string, listener: () => void) {
        marker.handlers[event] = listener
        return marker
      },
      getLngLat() {
        const [lng, lat] = marker.lngLat ?? [0, 0]
        return { lat, lng }
      }
    }
    markers.push(marker)
    return marker
  })
  const AttributionControl = vi.fn(function AttributionControlCtor() {})
  const gl = { Map, Marker, AttributionControl }
  return {
    gl,
    map,
    Map,
    Marker,
    AttributionControl,
    markers,
    source,
    handlers,
    state,
    attributionEl
  }
}

const LINES: PlannedRouteMapLine[] = [
  {
    key: 'a',
    style: 'solid',
    points: [
      { lat: 52, lng: 5 },
      { lat: 52.1, lng: 5.1 }
    ]
  },
  {
    key: 'b',
    style: 'dashed',
    points: [
      { lat: 52.1, lng: 5.1 },
      { lat: 52.2, lng: 5.3 }
    ]
  },
  {
    key: 'c',
    style: 'pending',
    points: [
      { lat: 52.2, lng: 5.3 },
      { lat: 52.3, lng: 5.4 }
    ]
  }
]

const MARKERS: PlannedRouteMapMarker[] = [
  { lat: 52, lng: 5, role: 'start' },
  { lat: 52.1, lng: 5.1, role: 'via' },
  { lat: 52.3, lng: 5.4, role: 'end' }
]

type Props = Parameters<typeof PlannedRouteMap>[0]

const renderMap = (
  fake: ReturnType<typeof createFakeGl>,
  overrides: Partial<Props> = {}
) => {
  const glProvider: GlProviderOptions = {
    loadModule: () => Promise.resolve(fake.gl),
    mapOptions: { style: 'test-style' },
    label: 'OpenFreeMap',
    customAttribution: 'MapLibre credit'
  }
  const props: Props = {
    lines: LINES,
    markers: MARKERS,
    ariaLabel: 'Route map',
    glProvider,
    onTap: vi.fn(),
    onMarkerDragEnd: vi.fn(),
    onUnavailable: vi.fn(),
    ...overrides
  }
  const utils = render(<PlannedRouteMap {...props} />)
  const rerenderWith = (next: Partial<Props>) =>
    utils.rerender(<PlannedRouteMap {...props} {...next} />)
  return { props, rerenderWith, ...utils }
}

// The fake's load event lands outside act, so the effects that follow the
// ready state (markers, source data) are flushed here before a test reads them.
const ready = async () => {
  const zoomIn = await screen.findByRole('button', { name: 'Zoom in' })
  await act(async () => {})
  return zoomIn
}

describe('PlannedRouteMap', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the loading state until the map loads, then its own zoom buttons', async () => {
    const fake = createFakeGl()
    renderMap(fake)

    expect(screen.getByRole('region', { name: 'Route map' })).toBeVisible()
    expect(screen.getByText('Loading map')).toBeInTheDocument()

    fireEvent.click(await ready())
    expect(fake.map.zoomIn).toHaveBeenCalledWith({ duration: 250 })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(fake.map.zoomOut).toHaveBeenCalledWith({ duration: 250 })
    expect(screen.queryByText('Loading map')).toBeNull()
  })

  it('adds a folded compact attribution control with the provider credit', async () => {
    const fake = createFakeGl()
    renderMap(fake)
    await ready()

    expect(fake.Map).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionControl: false,
        style: 'test-style',
        center: [5.3, 52.1],
        zoom: 6
      })
    )
    expect(fake.AttributionControl).toHaveBeenCalledWith({
      compact: true,
      customAttribution: 'MapLibre credit'
    })
    expect(fake.attributionEl).not.toHaveClass('maplibregl-compact-show')
  })

  it('draws every line in one source, by style, in casing-solid-dashed-pending order', async () => {
    const fake = createFakeGl()
    renderMap(fake)
    await ready()

    expect(fake.map.addSource).toHaveBeenCalledWith('planned-route', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: LINES.map((line) => ({
          type: 'Feature',
          properties: { style: line.style },
          geometry: {
            type: 'LineString',
            coordinates: line.points.map((point) => [point.lng, point.lat])
          }
        }))
      }
    })
    const layers = fake.map.addLayer.mock.calls.map(
      (call: unknown[]) =>
        call[0] as {
          id: string
          filter: unknown
          paint: Record<string, unknown>
        }
    )
    expect(layers.map((layer) => [layer.id, layer.filter])).toEqual([
      ['planned-route-casing', ['!=', ['get', 'style'], 'pending']],
      ['planned-route-solid', ['==', ['get', 'style'], 'solid']],
      ['planned-route-dashed', ['==', ['get', 'style'], 'dashed']],
      ['planned-route-pending', ['==', ['get', 'style'], 'pending']]
    ])
    expect(layers[2].paint).toMatchObject({
      'line-color': ROUTE_LINE_COLOR,
      'line-dasharray': ROUTE_DASH_PATTERN
    })
  })

  it('updates the source when the lines change, without recreating the map', async () => {
    const fake = createFakeGl()
    const { rerenderWith } = renderMap(fake)
    await ready()
    fake.source.setData.mockClear()

    rerenderWith({ lines: [LINES[0]] })

    expect(fake.source.setData).toHaveBeenLastCalledWith({
      type: 'FeatureCollection',
      features: [expect.objectContaining({ properties: { style: 'solid' } })]
    })
    expect(fake.Map).toHaveBeenCalledTimes(1)
    expect(fake.map.remove).not.toHaveBeenCalled()
  })

  it('leaves out a line with fewer than two points', async () => {
    const fake = createFakeGl()
    const { rerenderWith } = renderMap(fake)
    await ready()

    rerenderWith({
      lines: [{ key: 'x', style: 'solid', points: [{ lat: 1, lng: 2 }] }]
    })

    expect(fake.source.setData).toHaveBeenLastCalledWith({
      type: 'FeatureCollection',
      features: []
    })
  })

  it('fits the route on first load', async () => {
    const fake = createFakeGl()
    renderMap(fake)
    await ready()

    expect(fake.map.fitBounds).toHaveBeenCalledTimes(1)
    expect(fake.map.fitBounds).toHaveBeenCalledWith(
      [
        [5, 52],
        [5.4, 52.3]
      ],
      { padding: 48, maxZoom: 16, duration: 0 }
    )
  })

  it('opens on the default view when there is no route', async () => {
    const fake = createFakeGl()
    renderMap(fake, { lines: [], markers: [] })
    await ready()

    expect(fake.map.fitBounds).not.toHaveBeenCalled()
    expect(fake.map.easeTo).not.toHaveBeenCalled()
  })

  it('centres a single point at zoom 14 instead of fitting it', async () => {
    const fake = createFakeGl()
    renderMap(fake, { lines: [], markers: [MARKERS[0]] })
    await ready()

    expect(fake.map.fitBounds).not.toHaveBeenCalled()
    expect(fake.map.easeTo).toHaveBeenCalledWith({
      center: [5, 52],
      zoom: 14,
      duration: 0
    })
  })

  it.each([
    { description: 'draggable when editable', editable: true },
    { description: 'fixed when not editable', editable: false }
  ])('creates the markers $description', async ({ editable }) => {
    const fake = createFakeGl()
    renderMap(fake, { editable })
    await ready()

    expect(fake.markers).toHaveLength(3)
    expect(fake.markers.map((marker) => marker.options.draggable)).toEqual([
      editable,
      editable,
      editable
    ])
    expect(fake.markers.map((marker) => marker.lngLat)).toEqual([
      [5, 52],
      [5.1, 52.1],
      [5.4, 52.3]
    ])
    expect(fake.markers[0].addedTo).toBe(fake.map)
    expect(fake.markers[0].options.element.style.backgroundColor).toBe(
      'rgb(22, 163, 74)'
    )
  })

  it('re-creates the markers when they change', async () => {
    const fake = createFakeGl()
    const { rerenderWith } = renderMap(fake, { editable: true })
    await ready()
    const first = [...fake.markers]

    rerenderWith({ editable: true, markers: MARKERS.slice(0, 2) })

    for (const marker of first) expect(marker.remove).toHaveBeenCalledTimes(1)
    expect(fake.markers).toHaveLength(5)
    expect(fake.markers.slice(3).map((marker) => marker.lngLat)).toEqual([
      [5, 52],
      [5.1, 52.1]
    ])
  })

  it('keeps a held marker while the markers change mid-drag, then rebuilds after the drop', async () => {
    const fake = createFakeGl()
    const onMarkerDragEnd = vi.fn()
    const { rerenderWith } = renderMap(fake, {
      editable: true,
      onMarkerDragEnd
    })
    await ready()
    const held = fake.markers[1]

    held.handlers.dragstart()
    // A snap answer lands while the marker is held.
    rerenderWith({ editable: true, onMarkerDragEnd, markers: [...MARKERS] })
    expect(held.remove).not.toHaveBeenCalled()
    expect(fake.markers).toHaveLength(3)

    held.lngLat = [6, 51]
    held.handlers.dragend()
    expect(onMarkerDragEnd).toHaveBeenCalledWith(1, { lat: 51, lng: 6 })
    // The drop's own update rebuilds the markers.
    rerenderWith({ editable: true, onMarkerDragEnd, markers: [...MARKERS] })
    expect(held.remove).toHaveBeenCalledTimes(1)
    expect(fake.markers).toHaveLength(6)
  })

  it('reports the index and coordinate of a dragged marker', async () => {
    const fake = createFakeGl()
    const onMarkerDragEnd = vi.fn()
    renderMap(fake, { editable: true, onMarkerDragEnd })
    await ready()

    // Where GL leaves a dragged marker.
    fake.markers[1].lngLat = [6, 51]
    fake.markers[1].handlers.dragend()

    expect(onMarkerDragEnd).toHaveBeenCalledWith(1, { lat: 51, lng: 6 })
  })

  it('reports a tap with a tolerance that halves one zoom level in', async () => {
    const fake = createFakeGl()
    const onTap = vi.fn()
    renderMap(fake, { onTap })
    await ready()

    const click = {
      lngLat: { lat: 52, lng: 5 },
      originalEvent: { clientX: 120, clientY: 80 }
    }
    fake.state.zoom = 12
    fake.handlers.click(click)
    fake.state.zoom = 13
    fake.handlers.click(click)

    const [first, second] = onTap.mock.calls.map((call) => call[0])
    expect(first.point).toEqual({ lat: 52, lng: 5 })
    expect(first.client).toEqual({ x: 120, y: 80 })
    // 16px at zoom 12 on latitude 52: about 188 m.
    expect(first.toleranceMeters).toBeCloseTo(188.2, 1)
    expect(second.toleranceMeters).toBeCloseTo(first.toleranceMeters / 2, 6)
  })

  it('reads the latest onTap without re-registering the click handler', async () => {
    const fake = createFakeGl()
    const { rerenderWith } = renderMap(fake)
    await ready()
    const nextOnTap = vi.fn()

    rerenderWith({ onTap: nextOnTap })
    fake.handlers.click({
      lngLat: { lat: 52, lng: 5 },
      originalEvent: { clientX: 1, clientY: 2 }
    })

    expect(nextOnTap).toHaveBeenCalledTimes(1)
    expect(
      fake.map.on.mock.calls.filter((call: unknown[]) => call[0] === 'click')
    ).toHaveLength(1)
  })

  it('fits or centres on a new focus nonce and ignores a repeated one', async () => {
    const fake = createFakeGl()
    const { rerenderWith } = renderMap(fake, { focus: null })
    await ready()
    fake.map.fitBounds.mockClear()

    rerenderWith({ focus: { type: 'fit', nonce: 1 } })
    expect(fake.map.fitBounds).toHaveBeenCalledTimes(1)
    expect(fake.map.fitBounds).toHaveBeenLastCalledWith(
      [
        [5, 52],
        [5.4, 52.3]
      ],
      { padding: 48, maxZoom: 16, duration: 300 }
    )

    rerenderWith({ focus: { type: 'fit', nonce: 1 } })
    expect(fake.map.fitBounds).toHaveBeenCalledTimes(1)

    fake.state.zoom = 16
    rerenderWith({
      focus: { type: 'center', point: { lat: 51, lng: 4 }, nonce: 2 }
    })
    expect(fake.map.easeTo).toHaveBeenLastCalledWith({
      center: [4, 51],
      zoom: 16,
      duration: 300
    })
    fake.state.zoom = 8
    rerenderWith({
      focus: { type: 'center', point: { lat: 51, lng: 4 }, nonce: 3 }
    })
    expect(fake.map.easeTo).toHaveBeenLastCalledWith({
      center: [4, 51],
      zoom: 14,
      duration: 300
    })
  })

  it('does not move the view when lines or markers change by themselves', async () => {
    const fake = createFakeGl()
    const { rerenderWith } = renderMap(fake)
    await ready()
    fake.map.fitBounds.mockClear()

    rerenderWith({ lines: [LINES[1]], markers: [MARKERS[2]] })

    expect(fake.map.fitBounds).not.toHaveBeenCalled()
    expect(fake.map.easeTo).not.toHaveBeenCalled()
  })

  it('removes the map and its markers on unmount', async () => {
    const fake = createFakeGl()
    const { unmount } = renderMap(fake)
    await ready()

    unmount()

    expect(fake.map.remove).toHaveBeenCalledTimes(1)
    for (const marker of fake.markers)
      expect(marker.remove).toHaveBeenCalledTimes(1)
  })

  it('reports the map unavailable when it never loads', async () => {
    vi.useFakeTimers()
    const fake = createFakeGl({ autoLoad: false })
    const onUnavailable = vi.fn()
    renderMap(fake, { onUnavailable })
    // Resolve the module load, which builds the map and arms the watchdog.
    await act(async () => {})
    expect(fake.Map).toHaveBeenCalledTimes(1)

    expect(PLANNED_ROUTE_MAP_LOAD_TIMEOUT_MS).toBe(20_000)
    act(() => vi.advanceTimersByTime(19_999))
    expect(onUnavailable).not.toHaveBeenCalled()

    act(() => vi.advanceTimersByTime(1))
    expect(onUnavailable).toHaveBeenCalledTimes(1)
  })

  it('reports the map unavailable when the module fails to load', async () => {
    const fake = createFakeGl()
    const onUnavailable = vi.fn()
    renderMap(fake, {
      onUnavailable,
      glProvider: {
        loadModule: () => Promise.reject(new Error('offline')),
        mapOptions: {},
        label: 'OpenFreeMap'
      }
    })

    await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1))
    expect(fake.Map).not.toHaveBeenCalled()
  })

  it('reports the map unavailable when drawing the route throws on load', async () => {
    const fake = createFakeGl({ addSourceThrows: true })
    const onUnavailable = vi.fn()
    renderMap(fake, { onUnavailable })

    await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Loading map')).toBeInTheDocument()
  })
})
