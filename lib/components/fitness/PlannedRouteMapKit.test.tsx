/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import {
  MAPKIT_LOAD_TIMEOUT_MS,
  type MapKitSurfaceModule
} from '@/lib/components/fitness/mapkitSurface'
import {
  type TestAnnotation,
  type TestMap,
  type TestOverlay,
  createMapKitTestDouble
} from '@/lib/components/fitness/mapkitTestDouble'
import type {
  PlannedRouteMapLine,
  PlannedRouteMapMarker
} from '@/lib/components/fitness/plannedRouteMapTypes'
import {
  ROUTE_CASING_COLOR,
  ROUTE_LINE_COLOR,
  ROUTE_PENDING_COLOR,
  ROUTE_PENDING_WIDTH_PX
} from '@/lib/components/fitness/routeLineStyle'
import { loadMapKitModule } from '@/lib/utils/mapkit'

import { PlannedRouteMapKit } from './PlannedRouteMapKit'

// MapKit never loads in jsdom: the loader stays pending unless a test resolves
// it with the in-memory test double.
vi.mock('@/lib/utils/mapkit', () => ({
  loadMapKitModule: vi.fn(() => new Promise(() => {}))
}))

const mockLoadMapKitModule = vi.mocked(loadMapKitModule)

// The double maps page space straight onto coordinates: x → longitude,
// y → latitude, so a marker at { lat: 10, lng: 5 } sits at page (5, 10).
const LINES: PlannedRouteMapLine[] = [
  {
    key: 'a',
    style: 'solid',
    points: [
      { lat: 10, lng: 5 },
      { lat: 10, lng: 8 }
    ]
  },
  {
    key: 'b',
    style: 'dashed',
    points: [
      { lat: 10, lng: 8 },
      { lat: 12, lng: 9 }
    ]
  },
  {
    key: 'c',
    style: 'pending',
    points: [
      { lat: 12, lng: 9 },
      { lat: 14, lng: 11 }
    ]
  }
]

const MARKERS: PlannedRouteMapMarker[] = [
  { lat: 10, lng: 5, role: 'start' },
  { lat: 10, lng: 8, role: 'via' },
  { lat: 14, lng: 11, role: 'end' }
]

type Props = Parameters<typeof PlannedRouteMapKit>[0]

// jsdom has no PointerEvent, and MouseEvent's pageX/pageY are read-only zeros.
const pointerEvent = (type: string, pageX: number, pageY: number) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'pageX', { value: pageX })
  Object.defineProperty(event, 'pageY', { value: pageY })
  return event
}

const renderMapKit = (overrides: Partial<Props> = {}) => {
  const props: Props = {
    lines: LINES,
    markers: MARKERS,
    ariaLabel: 'Route map',
    onTap: vi.fn(),
    onMarkerDragEnd: vi.fn(),
    onUnavailable: vi.fn(),
    ...overrides
  }
  const utils = render(<PlannedRouteMapKit {...props} />)
  const rerenderWith = (next: Partial<Props>) =>
    utils.rerender(<PlannedRouteMapKit {...props} {...next} />)
  return { props, rerenderWith, ...utils }
}

const withDouble = () => {
  const double = createMapKitTestDouble()
  mockLoadMapKitModule.mockImplementation((() =>
    Promise.resolve(double.mapkit)) as never)
  return double
}

const readyMap = async (
  double: ReturnType<typeof createMapKitTestDouble>
): Promise<TestMap> => {
  await screen.findByRole('button', { name: 'Zoom in' })
  // The ready state lands outside act: flush the effects that follow it
  // (overlays, annotations) before a test reads the double.
  await act(async () => {})
  const map = double.getMap()
  if (!map) throw new Error('map was never created')
  return map
}

const styleOf = (overlay: unknown) => (overlay as TestOverlay).styleOptions
const ghostCount = () =>
  screen
    .getByRole('region', { name: 'Route map' })
    .querySelectorAll(':scope > [aria-hidden="true"]').length

describe('PlannedRouteMapKit', () => {
  beforeEach(() => {
    mockLoadMapKitModule.mockReset()
    mockLoadMapKitModule.mockImplementation(
      (() => new Promise(() => {})) as never
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the loading state while MapKit is still loading', () => {
    renderMapKit()

    expect(screen.getByRole('region', { name: 'Route map' })).toBeVisible()
    expect(screen.getByText('Loading map')).toBeInTheDocument()
    expect(screen.queryByText('Apple Maps')).toBeNull()
  })

  it('builds a muted map without MapKit controls, with its own zoom buttons and chip', async () => {
    const double = withDouble()
    renderMapKit()
    const map = await readyMap(double)

    expect(double.maps).toHaveLength(1)
    expect(map.options).toEqual({
      mapType: 'mutedStandard',
      // A light page: the light basemap.
      colorScheme: 'light',
      showsMapTypeControl: false,
      showsZoomControl: false
    })
    expect(screen.getByText('Apple Maps')).toBeInTheDocument()
    expect(screen.queryByText('Loading map')).toBeNull()

    const before = map.region
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(map.animatedRegions.at(-1)?.span).toEqual({
      latitudeDelta: before.span.latitudeDelta / 2,
      longitudeDelta: before.span.longitudeDelta / 2
    })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(map.animatedRegions.at(-1)?.span).toEqual(before.span)
  })

  it('draws every casing first, then the solid, dashed and pending strokes', async () => {
    const double = withDouble()
    renderMapKit()
    const map = await readyMap(double)

    const overlays = map.currentOverlays as TestOverlay[]
    expect(overlays).toHaveLength(5)
    expect(overlays.map((overlay) => overlay.kind)).toEqual(
      Array(5).fill('polyline')
    )
    expect(overlays.map((overlay) => overlay.points[0])).toEqual([
      { latitude: 10, longitude: 5 },
      { latitude: 10, longitude: 8 },
      { latitude: 10, longitude: 5 },
      { latitude: 10, longitude: 8 },
      { latitude: 12, longitude: 9 }
    ])
    const [casingA, casingB, solid, dashed, pending] = overlays.map(styleOf)
    expect(casingA).toMatchObject({ strokeColor: ROUTE_CASING_COLOR })
    expect(casingB).toEqual(casingA)
    expect(casingB).not.toHaveProperty('lineDash')
    expect(solid).toMatchObject({ strokeColor: ROUTE_LINE_COLOR })
    expect(solid).not.toHaveProperty('lineDash')
    expect(dashed).toMatchObject({
      strokeColor: ROUTE_LINE_COLOR,
      lineDash: [8, 8]
    })
    expect(pending).toEqual({
      strokeColor: ROUTE_PENDING_COLOR,
      lineWidth: ROUTE_PENDING_WIDTH_PX,
      strokeOpacity: 1
    })
  })

  it('replaces the overlays when the lines change, without recreating the map', async () => {
    const double = withDouble()
    const { rerenderWith } = renderMapKit()
    const map = await readyMap(double)
    const first = [...map.currentOverlays]

    rerenderWith({ lines: [LINES[2]] })

    expect(map.removedOverlays).toEqual(first)
    expect(map.currentOverlays).toHaveLength(1)
    expect(styleOf(map.currentOverlays[0])).toMatchObject({
      strokeColor: ROUTE_PENDING_COLOR
    })
    expect(double.maps).toHaveLength(1)
    expect(map.destroyCount).toBe(0)
  })

  it('draws a centred, non-interactive annotation per marker and rebuilds them on change', async () => {
    const double = withDouble()
    const { rerenderWith } = renderMapKit()
    const map = await readyMap(double)

    const annotations = [...map.currentAnnotations] as TestAnnotation[]
    expect(annotations.map((annotation) => annotation.coordinate)).toEqual([
      { latitude: 10, longitude: 5 },
      { latitude: 10, longitude: 8 },
      { latitude: 14, longitude: 11 }
    ])
    for (const annotation of annotations) {
      expect(annotation.options).toEqual({ animates: false, enabled: false })
    }
    // A zero-sized anchor with the circle pulled back by half its size, so the
    // circle's centre lands on the coordinate MapKit anchors by.
    const [anchor, viaAnchor] = annotations.map((annotation) => {
      if (!annotation.element) throw new Error('annotation has no element')
      return annotation.element
    })
    expect(anchor.style.width).toBe('0px')
    expect(anchor.style.height).toBe('0px')
    expect(anchor.style.pointerEvents).toBe('none')
    const circle = anchor.firstElementChild as HTMLElement
    expect(circle.style.transform).toBe('translate(-50%, -50%)')
    expect(circle.style.width).toBe('18px')
    expect((viaAnchor.firstElementChild as HTMLElement).style.width).toBe(
      '16px'
    )

    rerenderWith({ markers: [MARKERS[0]] })

    expect(map.removedAnnotations).toEqual(annotations)
    expect(map.currentAnnotations).toHaveLength(1)
  })

  it('frames the route on first load without animating', async () => {
    const double = withDouble()
    renderMapKit()
    const map = await readyMap(double)

    expect(map.assignedRegions).toHaveLength(1)
    expect(map.assignedRegions[0].center).toEqual({
      latitude: 12,
      longitude: 8
    })
    expect(map.animatedRegions).toHaveLength(0)
  })

  it('opens on the default view when there is no route', async () => {
    const double = withDouble()
    renderMapKit({ lines: [], markers: [] })
    const map = await readyMap(double)

    expect(map.assignedRegions).toEqual([
      {
        center: { latitude: 52.1, longitude: 5.3 },
        span: { latitudeDelta: 6, longitudeDelta: 6 }
      }
    ])
  })

  it('reports a tap with its coordinate, a positive tolerance and the viewport point', async () => {
    const double = withDouble()
    const onTap = vi.fn()
    renderMapKit({ onTap })
    const map = await readyMap(double)
    const scrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
    Object.defineProperty(window, 'scrollY', { value: 100, configurable: true })

    try {
      map.emit('single-tap', { pointOnPage: { x: 5, y: 110 } })
    } finally {
      if (scrollY) Object.defineProperty(window, 'scrollY', scrollY)
    }

    expect(onTap).toHaveBeenCalledTimes(1)
    const tap = onTap.mock.calls[0][0]
    expect(tap.point).toEqual({ lat: 110, lng: 5 })
    expect(tap.toleranceMeters).toBeGreaterThan(0)
    expect(tap.client).toEqual({ x: 5, y: 10 })
  })

  it('ignores a tap without a page point', async () => {
    const double = withDouble()
    const onTap = vi.fn()
    renderMapKit({ onTap })
    const map = await readyMap(double)

    map.emit('single-tap', {})

    expect(onTap).not.toHaveBeenCalled()
  })

  it('drags a marker: gestures off, a ghost follows the pointer, the release point is reported', async () => {
    const double = withDouble()
    const onMarkerDragEnd = vi.fn()
    const onTap = vi.fn()
    renderMapKit({ editable: true, onMarkerDragEnd, onTap })
    const map = await readyMap(double)

    map.element.dispatchEvent(pointerEvent('pointerdown', 5, 10))
    expect(map.isScrollEnabled).toBe(false)
    expect(map.isZoomEnabled).toBe(false)
    expect(map.isRotationEnabled).toBe(false)
    expect(ghostCount()).toBe(0)

    map.element.dispatchEvent(pointerEvent('pointermove', 35, 10))
    expect(ghostCount()).toBe(1)

    map.element.dispatchEvent(pointerEvent('pointerup', 35, 10))
    expect(onMarkerDragEnd).toHaveBeenCalledTimes(1)
    expect(onMarkerDragEnd).toHaveBeenCalledWith(0, { lat: 10, lng: 35 })
    expect(map.isScrollEnabled).toBe(true)
    expect(map.isZoomEnabled).toBe(true)
    expect(map.isRotationEnabled).toBe(true)
    expect(ghostCount()).toBe(0)

    // The drag's release is not also a tap; the next press taps as usual.
    map.emit('single-tap', { pointOnPage: { x: 35, y: 10 } })
    expect(onTap).not.toHaveBeenCalled()
    map.element.dispatchEvent(pointerEvent('pointerdown', 60, 60))
    map.emit('single-tap', { pointOnPage: { x: 60, y: 60 } })
    expect(onTap).toHaveBeenCalledTimes(1)
  })

  it('drags the nearest marker when two are within reach', async () => {
    const double = withDouble()
    const onMarkerDragEnd = vi.fn()
    renderMapKit({ editable: true, onMarkerDragEnd })
    const map = await readyMap(double)

    map.element.dispatchEvent(pointerEvent('pointerdown', 7.5, 10))
    map.element.dispatchEvent(pointerEvent('pointermove', 20, 20))
    map.element.dispatchEvent(pointerEvent('pointerup', 20, 20))

    expect(onMarkerDragEnd).toHaveBeenCalledWith(1, { lat: 20, lng: 20 })
  })

  it('treats a press on a marker that does not move as a tap, not a drag', async () => {
    const double = withDouble()
    const onMarkerDragEnd = vi.fn()
    const onTap = vi.fn()
    renderMapKit({ editable: true, onMarkerDragEnd, onTap })
    const map = await readyMap(double)

    map.element.dispatchEvent(pointerEvent('pointerdown', 5, 10))
    map.element.dispatchEvent(pointerEvent('pointermove', 7, 11))
    expect(ghostCount()).toBe(0)
    map.element.dispatchEvent(pointerEvent('pointerup', 7, 11))
    map.emit('single-tap', { pointOnPage: { x: 7, y: 11 } })

    expect(onMarkerDragEnd).not.toHaveBeenCalled()
    expect(onTap).toHaveBeenCalledTimes(1)
    expect(map.isScrollEnabled).toBe(true)
  })

  it('finishes a drag released outside the map', async () => {
    const double = withDouble()
    const onMarkerDragEnd = vi.fn()
    renderMapKit({ editable: true, onMarkerDragEnd })
    const map = await readyMap(double)

    map.element.dispatchEvent(pointerEvent('pointerdown', 5, 10))
    window.dispatchEvent(pointerEvent('pointermove', 40, 40))
    window.dispatchEvent(pointerEvent('pointerup', 40, 40))

    expect(onMarkerDragEnd).toHaveBeenCalledWith(0, { lat: 40, lng: 40 })
    expect(map.isScrollEnabled).toBe(true)
  })

  it('aborts a drag on pointercancel', async () => {
    const double = withDouble()
    const onMarkerDragEnd = vi.fn()
    renderMapKit({ editable: true, onMarkerDragEnd })
    const map = await readyMap(double)

    map.element.dispatchEvent(pointerEvent('pointerdown', 5, 10))
    map.element.dispatchEvent(pointerEvent('pointermove', 35, 10))
    map.element.dispatchEvent(pointerEvent('pointercancel', 35, 10))
    map.element.dispatchEvent(pointerEvent('pointerup', 35, 10))

    expect(onMarkerDragEnd).not.toHaveBeenCalled()
    expect(map.isScrollEnabled).toBe(true)
    expect(ghostCount()).toBe(0)
  })

  it('starts no drag from a press away from every marker', async () => {
    const double = withDouble()
    const onMarkerDragEnd = vi.fn()
    renderMapKit({ editable: true, onMarkerDragEnd })
    const map = await readyMap(double)

    map.element.dispatchEvent(pointerEvent('pointerdown', 80, 60))
    expect(map.isScrollEnabled).toBe(true)
    map.element.dispatchEvent(pointerEvent('pointermove', 110, 60))
    map.element.dispatchEvent(pointerEvent('pointerup', 110, 60))

    expect(onMarkerDragEnd).not.toHaveBeenCalled()
    expect(ghostCount()).toBe(0)
  })

  it('starts no drag and leaves touch-action alone when not editable', async () => {
    const double = withDouble()
    const onMarkerDragEnd = vi.fn()
    renderMapKit({ onMarkerDragEnd })
    const map = await readyMap(double)

    expect(map.element.style.touchAction).toBe('')
    map.element.dispatchEvent(pointerEvent('pointerdown', 5, 10))
    expect(map.isScrollEnabled).toBe(true)
    map.element.dispatchEvent(pointerEvent('pointermove', 35, 10))
    map.element.dispatchEvent(pointerEvent('pointerup', 35, 10))

    expect(onMarkerDragEnd).not.toHaveBeenCalled()
  })

  it('suppresses touch panning only while editable', async () => {
    const double = withDouble()
    const { rerenderWith } = renderMapKit({ editable: true })
    const map = await readyMap(double)

    expect(map.element.style.touchAction).toBe('none')
    map.element.dispatchEvent(pointerEvent('pointerdown', 5, 10))

    rerenderWith({ editable: false })

    expect(map.element.style.touchAction).toBe('')
    // Turning editing off mid-drag hands the map its gestures back.
    expect(map.isScrollEnabled).toBe(true)
  })

  it('animates to the route or a point on a new focus nonce and ignores a repeated one', async () => {
    const double = withDouble()
    const { rerenderWith } = renderMapKit({ focus: null })
    const map = await readyMap(double)

    rerenderWith({ focus: { type: 'fit', nonce: 1 } })
    expect(map.animatedRegions).toHaveLength(1)
    expect(map.animatedRegions[0]).toEqual(map.assignedRegions[0])

    rerenderWith({ focus: { type: 'fit', nonce: 1 } })
    expect(map.animatedRegions).toHaveLength(1)

    rerenderWith({
      focus: { type: 'center', point: { lat: 1, lng: 2 }, nonce: 2 }
    })
    expect(map.animatedRegions[1]).toEqual({
      center: { latitude: 1, longitude: 2 },
      span: { latitudeDelta: 0.02, longitudeDelta: 0.02 }
    })
  })

  it('does not move the view when lines or markers change by themselves', async () => {
    const double = withDouble()
    const { rerenderWith } = renderMapKit()
    const map = await readyMap(double)

    rerenderWith({ lines: [LINES[0]], markers: [MARKERS[0]] })

    expect(map.assignedRegions).toHaveLength(1)
    expect(map.animatedRegions).toHaveLength(0)
  })

  it('reads the latest callbacks without re-registering the tap listener', async () => {
    const double = withDouble()
    const { rerenderWith } = renderMapKit()
    const map = await readyMap(double)
    const nextOnTap = vi.fn()

    rerenderWith({ onTap: nextOnTap })
    map.emit('single-tap', { pointOnPage: { x: 5, y: 10 } })

    expect(nextOnTap).toHaveBeenCalledTimes(1)
    expect(map.listenerCount('single-tap')).toBe(1)
  })

  it('restores the gestures, detaches its listeners and destroys the map on unmount', async () => {
    const double = withDouble()
    const { unmount } = renderMapKit({ editable: true })
    const map = await readyMap(double)
    map.element.dispatchEvent(pointerEvent('pointerdown', 5, 10))
    map.element.dispatchEvent(pointerEvent('pointermove', 35, 10))
    const removeEventListener = vi.spyOn(map.element, 'removeEventListener')

    unmount()

    expect(map.isScrollEnabled).toBe(true)
    expect(map.element.style.touchAction).toBe('')
    expect(map.listenerCount('single-tap')).toBe(0)
    expect(removeEventListener).toHaveBeenCalledWith(
      'pointerdown',
      expect.any(Function),
      true
    )
    expect(map.destroyCount).toBe(1)
  })

  it('reports the map unavailable when MapKit never loads', async () => {
    vi.useFakeTimers()
    const onUnavailable = vi.fn()
    renderMapKit({ onUnavailable })

    expect(MAPKIT_LOAD_TIMEOUT_MS).toBe(20_000)
    act(() => vi.advanceTimersByTime(19_999))
    expect(onUnavailable).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(onUnavailable).toHaveBeenCalledTimes(1)
  })

  it('reports the map unavailable when the MapKit module fails to load', async () => {
    mockLoadMapKitModule.mockReturnValueOnce(
      Promise.reject(new Error('offline')) as never
    )
    const onUnavailable = vi.fn()
    renderMapKit({ onUnavailable })

    await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1))
  })

  it('reports the map unavailable when the map constructor throws', async () => {
    const double = withDouble()
    ;(double.mapkit as { Map: unknown }).Map = function ThrowingMap() {
      throw new Error('no map')
    }
    const onUnavailable = vi.fn()
    renderMapKit({ onUnavailable })

    await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Loading map')).toBeInTheDocument()
  })

  it('destroys a map that throws while it is being set up', async () => {
    const double = withDouble()
    ;(double.mapkit as { CoordinateRegion: unknown }).CoordinateRegion =
      function ThrowingRegion() {
        throw new Error('bad region')
      } as unknown as MapKitSurfaceModule['CoordinateRegion']
    const onUnavailable = vi.fn()
    renderMapKit({ onUnavailable })

    await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1))
    expect(double.getMap()?.destroyCount).toBe(1)
    expect(double.getMap()?.listenerCount('single-tap')).toBe(0)
  })
})
