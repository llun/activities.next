/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  FitnessRouteSample,
  FitnessRouteSegment
} from '@/lib/client/fitnessRoutes'
import { ROUTE_PRIVACY_HINT_TAP_TIMEOUT_MS } from '@/lib/components/fitness/RoutePrivacyHint'
import type { Attachment } from '@/lib/types/domain/attachment'
import { loadMaplibreModule } from '@/lib/utils/maplibre'

import {
  ActivityMapPanel,
  MAP_ACTIVE_POINT_SOURCE_ID,
  MAP_COVER_MAX_MS,
  MAP_LOAD_TIMEOUT_MS,
  MAP_ROUTE_CASING_LAYER_ID,
  MAP_ROUTE_HIDDEN_HIT_LAYER_ID,
  MAP_ROUTE_SOURCE_ID
} from './ActivityMapPanel'

vi.mock('@/lib/utils/maplibre', () => ({
  OPENFREEMAP_STYLE_URL: 'https://tiles.openfreemap.org/styles/bright',
  OPENFREEMAP_DARK_STYLE_URL: 'https://tiles.openfreemap.org/styles/dark',
  OPENFREEMAP_HEATMAP_STYLE_URL:
    'https://tiles.openfreemap.org/styles/positron',
  loadMaplibreModule: vi.fn()
}))

vi.mock('@/lib/components/posts/media', () => ({
  Media: ({
    attachment,
    loading,
    fetchPriority
  }: {
    attachment: Attachment
    loading?: string
    fetchPriority?: string
  }) => (
    <div
      data-testid="media-attachment"
      data-attachment-id={attachment.id}
      data-loading={loading}
      data-fetchpriority={fetchPriority}
    />
  )
}))

vi.mock('@/lib/components/fitness/ActivityRouteMapKit', () => ({
  ActivityRouteMapKit: ({
    routeSegments,
    routeSamples,
    highlightedElapsedSeconds,
    onUnavailable,
    onDrawn,
    photoPins
  }: {
    routeSegments: FitnessRouteSegment[]
    routeSamples: FitnessRouteSample[]
    highlightedElapsedSeconds?: number | null
    onUnavailable?: () => void
    onDrawn?: () => void
    photoPins?: unknown[]
  }) => (
    <div
      data-testid="mapkit-route-map"
      data-photo-pins-count={photoPins?.length ?? 0}
      data-segments-count={routeSegments.length}
      data-samples-count={routeSamples.length}
      data-highlighted-elapsed={
        typeof highlightedElapsedSeconds === 'number'
          ? String(highlightedElapsedSeconds)
          : ''
      }
    >
      <button
        type="button"
        data-testid="mapkit-trigger-unavailable"
        onClick={onUnavailable}
      >
        Fail MapKit
      </button>
      <button
        type="button"
        data-testid="mapkit-trigger-drawn"
        onClick={onDrawn}
      >
        Draw MapKit
      </button>
    </div>
  )
}))

const sampleRoute: FitnessRouteSample[] = [
  {
    lat: 37.7749,
    lng: -122.4194,
    timestamp: 1716806520,
    elapsedSeconds: 0,
    altitude: 10,
    heartRate: 110,
    speed: 18
  },
  {
    lat: 37.7755,
    lng: -122.418,
    timestamp: 1716806580,
    elapsedSeconds: 60,
    altitude: 12,
    heartRate: 120,
    speed: 20
  },
  {
    lat: 37.776,
    lng: -122.417,
    timestamp: 1716806640,
    elapsedSeconds: 120,
    altitude: 15,
    heartRate: 130,
    speed: 22
  }
]

const sampleAttachment: Attachment = {
  id: 'att-map-1',
  actorId: 'actor-1',
  statusId: 'status-1',
  type: 'Document',
  mediaType: 'image/png',
  url: 'https://media.activities.local/map.png',
  width: 800,
  height: 600,
  name: 'Route map',
  blurhash: 'U4720h00_3?b_3%M?bof_3of?b_3?bof?bof',
  createdAt: 1716806520,
  updatedAt: 1716806520
}

interface GlMockHarness {
  map: {
    addSource: ReturnType<typeof vi.fn>
    addLayer: ReturnType<typeof vi.fn>
    once: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
    getCanvas: ReturnType<typeof vi.fn>
    getSource: ReturnType<typeof vi.fn>
    getZoom: ReturnType<typeof vi.fn>
    getBounds: ReturnType<typeof vi.fn>
    fitBounds: ReturnType<typeof vi.fn>
    setMinZoom: ReturnType<typeof vi.fn>
    setMaxBounds: ReturnType<typeof vi.fn>
    zoomIn: ReturnType<typeof vi.fn>
    zoomOut: ReturnType<typeof vi.fn>
    remove: ReturnType<typeof vi.fn>
  }
  canvas: HTMLCanvasElement
  handlers: Map<string, (event: { point: { x: number; y: number } }) => void>
  layers: string[]
  sources: Map<string, { setData: ReturnType<typeof vi.fn> }>
  MapConstructor: ReturnType<typeof vi.fn>
  markers: Array<{
    element: HTMLElement
    lngLat: [number, number] | null
    remove: ReturnType<typeof vi.fn<() => void>>
  }>
}

const setupGlMock = (autoFireLoad = true): GlMockHarness => {
  const handlers = new Map<
    string,
    (event: { point: { x: number; y: number } }) => void
  >()
  const layers: string[] = []
  const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>()
  const canvas = document.createElement('canvas')

  const map = {
    addSource: vi.fn((id: string, _source: Record<string, unknown>) => {
      const sourceObj = { setData: vi.fn() }
      sources.set(id, sourceObj)
    }),
    addLayer: vi.fn((layer: { id: string }) => {
      layers.push(layer.id)
    }),
    once: vi.fn((event: string, listener: () => void) => {
      if (event === 'load' && autoFireLoad) {
        listener()
      }
    }),
    on: vi.fn(
      (
        event: string,
        layerId: string,
        listener: (payload: { point: { x: number; y: number } }) => void
      ) => {
        handlers.set(`${event}:${layerId}`, listener)
      }
    ),
    getCanvas: vi.fn(() => canvas),
    getSource: vi.fn((id: string) => sources.get(id)),
    getZoom: vi.fn(() => 14),
    // The view fitBounds left, wider than the route (a 16:9 frame).
    getBounds: vi.fn(() => ({
      getWest: () => -122.45,
      getSouth: () => 37.76,
      getEast: () => -122.39,
      getNorth: () => 37.79
    })),
    fitBounds: vi.fn(),
    setMinZoom: vi.fn(),
    setMaxBounds: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    remove: vi.fn()
  }

  const MapConstructor = vi.fn(function MapStub() {
    return map
  })

  class LngLatBoundsStub {
    sw: [number, number]
    ne: [number, number]
    constructor(sw: [number, number], ne: [number, number]) {
      this.sw = [...sw]
      this.ne = [...ne]
    }
    extend([lng, lat]: [number, number]) {
      this.sw = [Math.min(this.sw[0], lng), Math.min(this.sw[1], lat)]
      this.ne = [Math.max(this.ne[0], lng), Math.max(this.ne[1], lat)]
      return this
    }
  }

  const markers: GlMockHarness['markers'] = []
  class MarkerStub {
    entry: GlMockHarness['markers'][number]
    constructor({ element }: { element: HTMLElement }) {
      this.entry = { element, lngLat: null, remove: vi.fn() }
      markers.push(this.entry)
    }
    setLngLat(lngLat: [number, number]) {
      this.entry.lngLat = lngLat
      return this
    }
    addTo() {
      return this
    }
    remove() {
      this.entry.remove()
    }
  }

  vi.mocked(loadMaplibreModule).mockResolvedValue({
    Map: MapConstructor,
    LngLatBounds: LngLatBoundsStub,
    Marker: MarkerStub
  } as never)

  return { map, canvas, handlers, layers, sources, MapConstructor, markers }
}

describe('ActivityMapPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('no route & fallback rendering', () => {
    it('renders static attachment preview when no route exists and attachment is provided', () => {
      const onOpenMap = vi.fn()
      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={[]}
          routeSegments={[]}
          mapProvider={{ type: 'osm' }}
          onOpenMap={onOpenMap}
        />
      )

      const media = screen.getByTestId('media-attachment')
      expect(media).toBeInTheDocument()
      expect(media).toHaveAttribute('data-loading', 'eager')
      expect(media).toHaveAttribute('data-fetchpriority', 'high')

      const previewButton = screen.getByRole('button', {
        name: 'Open enlarged route map'
      })
      expect(previewButton).toBeInTheDocument()
      fireEvent.click(previewButton)
      expect(onOpenMap).toHaveBeenCalledTimes(1)

      const iconButton = screen.getByRole('button', {
        name: 'Open route map image'
      })
      expect(iconButton).toBeInTheDocument()
      fireEvent.click(iconButton)
      expect(onOpenMap).toHaveBeenCalledTimes(2)
    })

    // The static preview's crop cuts the baked-in Apple logo off, so the chip
    // carries the attribution wherever an Apple map shows the preview.
    it.each([
      {
        name: 'an Apple map with no route',
        props: {
          routeSamples: [],
          routeSegments: [],
          mapProvider: { type: 'apple' as const }
        },
        fallsBack: false,
        showsChip: true
      },
      {
        name: 'an Apple map that falls back once MapKit is unavailable',
        props: {
          routeSamples: sampleRoute,
          mapProvider: { type: 'apple' as const }
        },
        fallsBack: true,
        showsChip: true
      },
      {
        name: 'another provider',
        props: {
          routeSamples: [],
          routeSegments: [],
          mapProvider: { type: 'osm' as const }
        },
        fallsBack: false,
        showsChip: false
      }
    ])(
      'labels the static preview as Apple Maps: $showsChip for $name',
      ({ props, fallsBack, showsChip }) => {
        render(
          <ActivityMapPanel
            mapAttachment={sampleAttachment}
            onOpenMap={vi.fn()}
            {...props}
          />
        )

        if (fallsBack) {
          // Still the interactive map (under the route image's cover).
          expect(
            screen.queryByRole('button', { name: 'Open enlarged route map' })
          ).not.toBeInTheDocument()
          fireEvent.click(screen.getByTestId('mapkit-trigger-unavailable'))
        }

        expect(screen.getByTestId('media-attachment')).toBeInTheDocument()
        if (showsChip) {
          expect(screen.getByText('Apple Maps')).toBeInTheDocument()
        } else {
          expect(screen.queryByText('Apple Maps')).not.toBeInTheDocument()
        }
      }
    )

    it('renders "Map preview unavailable" when neither route nor attachment is available', () => {
      render(
        <ActivityMapPanel
          routeSamples={[]}
          routeSegments={[]}
          mapProvider={{ type: 'osm' }}
        />
      )

      expect(screen.getByText('Map preview unavailable')).toBeInTheDocument()
    })

    it('renders route data loading banner when route is loading and no map is active', () => {
      render(
        <ActivityMapPanel
          routeSamples={[]}
          routeSegments={[]}
          isRouteDataLoading={true}
          mapProvider={{ type: 'osm' }}
        />
      )

      expect(screen.getByRole('status')).toBeInTheDocument()
    })

    it('keeps the loading pill silent when the screen announces the load elsewhere', () => {
      render(
        <ActivityMapPanel
          routeSamples={[]}
          routeSegments={[]}
          isRouteDataLoading={true}
          announceLoading={false}
          mapProvider={{ type: 'osm' }}
        />
      )

      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(
        screen.queryByText('Loading interactive route')
      ).not.toBeInTheDocument()
    })

    it('keeps the route image with no overlay when the route data failed', () => {
      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={[]}
          routeSegments={[]}
          routeDataError="Could not load route data"
          mapProvider={{ type: 'osm' }}
        />
      )

      // The activity page says it once, above its sections.
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.getByTestId('media-attachment')).toBeInTheDocument()
    })
  })

  describe('route image hand-over', () => {
    const cover = () => screen.queryByTestId('route-map-cover')

    it('keeps the route image over the GL map until it is drawn, then fades it out', async () => {
      const { map, MapConstructor } = setupGlMock()
      let fireIdle: (() => void) | undefined
      map.once.mockImplementation((event: string, listener: () => void) => {
        if (event === 'load') listener()
        if (event === 'idle') fireIdle = listener
      })

      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))

      expect(cover()).toBeInTheDocument()
      expect(cover()).toHaveAttribute('aria-hidden', 'true')
      expect(cover()).not.toHaveClass('opacity-0')
      expect(fireIdle).toBeDefined()

      act(() => fireIdle?.())
      expect(cover()).toHaveClass('opacity-0')
      await waitFor(() => expect(cover()).toBeNull())
    })

    it('hands over even when the map never goes idle', async () => {
      vi.useFakeTimers()
      const { MapConstructor } = setupGlMock()

      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(MapConstructor).toHaveBeenCalledTimes(1)
      expect(cover()).not.toHaveClass('opacity-0')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MAP_COVER_MAX_MS)
      })
      expect(cover()).toHaveClass('opacity-0')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(cover()).toBeNull()
    })

    it('does not bring the image back over another recording’s map', async () => {
      const { map, MapConstructor } = setupGlMock()
      // The first map never reaches idle before the reader switches.
      map.once.mockImplementation((event: string, listener: () => void) => {
        if (event === 'load') listener()
      })
      const { rerender } = render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))
      expect(cover()).toBeInTheDocument()

      // Another recording: its route is loading, then arrives.
      rerender(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={[]}
          isRouteDataLoading
          mapProvider={{ type: 'osm' }}
        />
      )
      rerender(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute.slice(1)}
          mapProvider={{ type: 'osm' }}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(2))
      expect(cover()).toBeNull()
    })

    it('does not cover a map the page did not arrive with', async () => {
      const { MapConstructor } = setupGlMock()
      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          coverWhileDrawing={false}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))
      expect(cover()).toBeNull()
    })

    it('keeps the Apple attribution on the route image while it covers the map', () => {
      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'apple' }}
        />
      )

      expect(
        within(cover() as HTMLElement).getByText(/Apple Maps/i)
      ).toBeInTheDocument()
    })

    it('keeps the route image over the Apple map until it is drawn', async () => {
      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'apple' }}
        />
      )

      expect(cover()).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('mapkit-trigger-drawn'))
      expect(cover()).toHaveClass('opacity-0')
      await waitFor(() => expect(cover()).toBeNull())
    })

    it('shows a skeleton frame, not "Map preview unavailable", when there is no image while the route loads', () => {
      const { container } = render(
        <ActivityMapPanel
          routeSamples={[]}
          routeSegments={[]}
          isRouteDataLoading
          mapProvider={{ type: 'osm' }}
        />
      )

      expect(
        container.querySelector('[data-slot="skeleton-bar"]')
      ).toBeInTheDocument()
      expect(screen.queryByText('Map preview unavailable')).toBeNull()
    })

    it('shows no visible loading mark or Play key while the route loads', () => {
      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={[]}
          routeSegments={[]}
          isRouteDataLoading
          mapProvider={{ type: 'osm' }}
          onOpenMap={vi.fn()}
        />
      )

      // The image is complete content and is itself the way to open the map.
      expect(
        screen.getByRole('button', { name: 'Open enlarged route map' })
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Open route map image' })
      ).toBeNull()
      expect(screen.getByRole('status')).toHaveClass('sr-only')
      expect(screen.getByRole('status')).toHaveTextContent(
        'Loading interactive route'
      )
    })
  })

  describe('photo pins', () => {
    const pins = [
      {
        attachmentId: 'photo-1',
        latitude: 37.7755,
        longitude: -122.418,
        thumbnailUrl: 'https://media.activities.local/photo-1.jpg',
        label: 'A heron by the river'
      }
    ]

    it('draws each pin on the GL map and opens its photo on click', async () => {
      const { markers, MapConstructor } = setupGlMock()
      const onOpenPhoto = vi.fn()
      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          photoPins={pins}
          onOpenPhoto={onOpenPhoto}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(markers).toHaveLength(1))

      const [marker] = markers
      expect(marker.lngLat).toEqual([-122.418, 37.7755])
      // A pointer shortcut only: the map is one image to assistive
      // technology, and the photo stays in the post's media.
      expect(marker.element).toHaveAttribute('aria-hidden', 'true')
      const button = marker.element.querySelector('button')!
      expect(button.tabIndex).toBe(-1)
      expect(button.querySelector('img')).toHaveAttribute(
        'src',
        'https://media.activities.local/photo-1.jpg'
      )
      fireEvent.click(button)
      expect(onOpenPhoto).toHaveBeenCalledWith('photo-1')
    })

    it('takes the pins away when they change', async () => {
      const { markers, MapConstructor } = setupGlMock()
      const { rerender } = render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          photoPins={pins}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(markers).toHaveLength(1))
      rerender(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          photoPins={[]}
        />
      )
      expect(markers[0].remove).toHaveBeenCalled()
      expect(markers).toHaveLength(1)
    })

    it('lets the reader pan to a pin placed off the route', async () => {
      const { map, MapConstructor } = setupGlMock()
      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          photoPins={[{ ...pins[0], latitude: 37.9, longitude: -122.6 }]}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))
      expect(map.setMaxBounds).toHaveBeenCalledWith(
        expect.objectContaining({ sw: [-122.6, 37.76], ne: [-122.39, 37.9] })
      )
    })

    it('widens the pan limit for pins that arrive after the map loaded', async () => {
      const { map, MapConstructor, markers } = setupGlMock()
      const { rerender } = render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          photoPins={[]}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(map.setMaxBounds).toHaveBeenCalled())
      expect(map.setMaxBounds).not.toHaveBeenCalledWith(
        expect.objectContaining({ ne: [-122.39, 37.9] })
      )
      rerender(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          photoPins={[{ ...pins[0], latitude: 37.9, longitude: -122.6 }]}
        />
      )
      await waitFor(() => expect(markers).toHaveLength(1))
      expect(MapConstructor).toHaveBeenCalledTimes(1)
      expect(map.setMaxBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ sw: [-122.6, 37.76], ne: [-122.39, 37.9] })
      )
    })

    it('draws the pins again on a re-created map and removes them on unmount', async () => {
      const { markers, MapConstructor } = setupGlMock()
      const { rerender, unmount } = render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          photoPins={pins}
        />
      )
      await waitFor(() => expect(markers).toHaveLength(1))
      // A new route re-creates the map.
      rerender(
        <ActivityMapPanel
          routeSamples={sampleRoute.slice(0, 2)}
          mapProvider={{ type: 'osm' }}
          photoPins={pins}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(markers).toHaveLength(2))
      expect(markers[0].remove).toHaveBeenCalled()
      expect(markers[1].remove).not.toHaveBeenCalled()
      unmount()
      expect(markers[1].remove).toHaveBeenCalled()
    })

    it('hands the pins to the Apple map', () => {
      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'apple' }}
          photoPins={pins}
        />
      )
      expect(screen.getByTestId('mapkit-route-map')).toHaveAttribute(
        'data-photo-pins-count',
        '1'
      )
    })
  })

  describe('supported providers & valid routes', () => {
    it('renders Apple MapKit when mapProvider is apple', () => {
      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'apple' }}
          highlightedElapsedSeconds={60}
        />
      )

      const mapkit = screen.getByTestId('mapkit-route-map')
      expect(mapkit).toBeInTheDocument()
      expect(mapkit).toHaveAttribute('data-highlighted-elapsed', '60')
      expect(mapkit).toHaveAttribute('data-samples-count', '3')
      expect(mapkit).toHaveAttribute('data-segments-count', '1')
    })

    it('draws the route casing before, so under, both route lines', async () => {
      const { layers, MapConstructor } = setupGlMock()

      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )
      await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))

      // Layers draw in the order they are added, so the casing has to come
      // before BOTH lines to sit under them.
      expect(layers.indexOf(MAP_ROUTE_CASING_LAYER_ID)).toBeGreaterThanOrEqual(
        0
      )
      expect(layers.indexOf(MAP_ROUTE_CASING_LAYER_ID)).toBeLessThan(
        layers.indexOf('activity-route-line-visible')
      )
      expect(layers.indexOf(MAP_ROUTE_CASING_LAYER_ID)).toBeLessThan(
        layers.indexOf('activity-route-line-hidden')
      )
    })

    it('initializes GL map for OSM provider and registers layers, sources, and bounds', async () => {
      const { map, layers, MapConstructor } = setupGlMock()

      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )

      await waitFor(() => {
        expect(MapConstructor).toHaveBeenCalledTimes(1)
      })

      expect(screen.getByLabelText('Activity route map')).toBeInTheDocument()
      expect(map.addSource).toHaveBeenCalledWith(
        MAP_ROUTE_SOURCE_ID,
        expect.objectContaining({
          type: 'geojson'
        })
      )
      expect(layers).toContain(MAP_ROUTE_CASING_LAYER_ID)
      expect(layers).toContain('activity-route-line-visible')
      expect(layers).toContain('activity-route-line-hidden')
      expect(layers).toContain(MAP_ROUTE_HIDDEN_HIT_LAYER_ID)
      expect(layers).toContain('activity-active-point-ring')
      expect(layers).toContain('activity-active-point-core')

      expect(map.fitBounds).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          padding: 28,
          maxZoom: 16,
          duration: 0
        })
      )
      expect(map.setMinZoom).toHaveBeenCalled()
      // Panning is limited to the route's vicinity, but never to less than
      // the fitted view, or the map would zoom in past the route to fit.
      expect(map.setMaxBounds).toHaveBeenCalledWith(
        expect.objectContaining({
          sw: [-122.45, 37.76],
          ne: [-122.39, 37.79]
        })
      )

      // Zoom controls
      const zoomInBtn = screen.getByLabelText('Zoom in map')
      const zoomOutBtn = screen.getByLabelText('Zoom out map')
      fireEvent.click(zoomInBtn)
      expect(map.zoomIn).toHaveBeenCalledWith({ duration: 250 })
      fireEvent.click(zoomOutBtn)
      expect(map.zoomOut).toHaveBeenCalledWith({ duration: 250 })
    })

    it('draws the dark style on a dark page, and rebuilds on the light one when the theme changes', async () => {
      const { map, MapConstructor } = setupGlMock()
      document.documentElement.classList.add('dark')
      try {
        render(
          <ActivityMapPanel
            routeSamples={sampleRoute}
            mapProvider={{ type: 'osm' }}
          />
        )

        await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(1))
        expect(MapConstructor).toHaveBeenLastCalledWith(
          expect.objectContaining({
            style: 'https://tiles.openfreemap.org/styles/dark'
          })
        )

        act(() => document.documentElement.classList.remove('dark'))

        await waitFor(() => expect(MapConstructor).toHaveBeenCalledTimes(2))
        expect(map.remove).toHaveBeenCalled()
        expect(MapConstructor).toHaveBeenLastCalledWith(
          expect.objectContaining({
            style: 'https://tiles.openfreemap.org/styles/bright'
          })
        )
      } finally {
        document.documentElement.classList.remove('dark')
      }
    })

    it('normalizes raw samples into a single segment when routeSegments is omitted', async () => {
      const { map } = setupGlMock()

      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )

      await waitFor(() => {
        expect(map.addSource).toHaveBeenCalled()
      })

      const routeCall = map.addSource.mock.calls.find(
        ([id]) => id === MAP_ROUTE_SOURCE_ID
      )
      expect(routeCall).toBeDefined()
      const data = routeCall![1].data as {
        type: string
        features: Array<{ properties: { isHiddenByPrivacy: boolean } }>
      }
      expect(data.features).toHaveLength(1)
      expect(data.features[0].properties.isHiddenByPrivacy).toBe(false)
    })
  })

  describe('privacy segments & hint interactions', () => {
    const privacySegments: FitnessRouteSegment[] = [
      {
        isHiddenByPrivacy: false,
        samples: sampleRoute.slice(0, 2)
      },
      {
        isHiddenByPrivacy: true,
        samples: sampleRoute.slice(1)
      }
    ]

    it('shows description for privacy segments and adds hidden hit layer', async () => {
      const { layers } = setupGlMock()

      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          routeSegments={privacySegments}
          mapProvider={{ type: 'osm' }}
        />
      )

      await waitFor(() => {
        expect(layers).toContain(MAP_ROUTE_HIDDEN_HIT_LAYER_ID)
      })

      expect(
        screen.getByText(/hidden sections are drawn in green/i)
      ).toBeInTheDocument()
    })

    it('handles mousemove and mouseleave over privacy hit layer', async () => {
      const { canvas, handlers } = setupGlMock()

      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          routeSegments={privacySegments}
          mapProvider={{ type: 'osm' }}
        />
      )

      await waitFor(() => {
        expect(handlers.has(`mousemove:${MAP_ROUTE_HIDDEN_HIT_LAYER_ID}`)).toBe(
          true
        )
      })

      expect(screen.queryByTestId('route-privacy-hint')).not.toBeInTheDocument()

      await act(async () => {
        handlers.get(`mousemove:${MAP_ROUTE_HIDDEN_HIT_LAYER_ID}`)?.({
          point: { x: 50, y: 80 }
        })
      })

      const hint = screen.getByTestId('route-privacy-hint')
      expect(hint).toHaveTextContent('Hidden from other viewers')
      expect(hint).toHaveStyle({ left: '50px', top: '80px' })
      expect(canvas.style.cursor).toBe('help')

      await act(async () => {
        handlers.get(`mouseleave:${MAP_ROUTE_HIDDEN_HIT_LAYER_ID}`)?.({
          point: { x: 0, y: 0 }
        })
      })

      expect(screen.queryByTestId('route-privacy-hint')).not.toBeInTheDocument()
      expect(canvas.style.cursor).toBe('')
    })

    it('retires tap-opened privacy hint after timeout on touch pointer', async () => {
      const { handlers } = setupGlMock()

      render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          routeSegments={privacySegments}
          mapProvider={{ type: 'osm' }}
        />
      )

      await waitFor(() => {
        expect(handlers.has(`click:${MAP_ROUTE_HIDDEN_HIT_LAYER_ID}`)).toBe(
          true
        )
      })
      vi.useFakeTimers()

      await act(async () => {
        handlers.get(`click:${MAP_ROUTE_HIDDEN_HIT_LAYER_ID}`)?.({
          point: { x: 30, y: 40 }
        })
      })

      expect(screen.getByTestId('route-privacy-hint')).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(ROUTE_PRIVACY_HINT_TAP_TIMEOUT_MS - 1)
      })
      expect(screen.getByTestId('route-privacy-hint')).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.queryByTestId('route-privacy-hint')).not.toBeInTheDocument()
    })

    it('leaves clicked hint up on hover-capable devices', async () => {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: (query: string) => ({ matches: true, media: query })
      })

      try {
        const { handlers } = setupGlMock()

        render(
          <ActivityMapPanel
            routeSamples={sampleRoute}
            routeSegments={privacySegments}
            mapProvider={{ type: 'osm' }}
          />
        )

        await waitFor(() => {
          expect(handlers.has(`click:${MAP_ROUTE_HIDDEN_HIT_LAYER_ID}`)).toBe(
            true
          )
        })
        vi.useFakeTimers()

        await act(async () => {
          handlers.get(`click:${MAP_ROUTE_HIDDEN_HIT_LAYER_ID}`)?.({
            point: { x: 25, y: 35 }
          })
        })

        act(() => {
          vi.advanceTimersByTime(ROUTE_PRIVACY_HINT_TAP_TIMEOUT_MS * 2)
        })

        expect(screen.getByTestId('route-privacy-hint')).toBeInTheDocument()
      } finally {
        Reflect.deleteProperty(window, 'matchMedia')
      }
    })
  })

  describe('provider failure & timeout handling', () => {
    it('falls back to static preview when GL module loading fails', async () => {
      vi.mocked(loadMaplibreModule).mockRejectedValue(
        new Error('Network error loading maplibre')
      )

      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent(
        'Interactive map unavailable. Using static preview.'
      )
      // Clear of the expand button.
      expect(alert).toHaveClass('left-3', 'right-14', 'top-3')
      expect(alert).not.toHaveClass('inset-x-3')
      expect(screen.getByTestId('media-attachment')).toBeInTheDocument()
    })

    it('falls back to static preview when GL map load times out (watchdog)', async () => {
      vi.useFakeTimers()
      try {
        const { map } = setupGlMock(false)

        render(
          <ActivityMapPanel
            mapAttachment={sampleAttachment}
            routeSamples={sampleRoute}
            mapProvider={{ type: 'osm' }}
          />
        )

        await act(async () => {
          vi.advanceTimersByTime(1000)
        })

        expect(
          screen.queryByText(
            'Interactive map unavailable. Using static preview.'
          )
        ).not.toBeInTheDocument()

        await act(async () => {
          vi.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS)
        })

        expect(
          screen.getByText('Interactive map unavailable. Using static preview.')
        ).toBeInTheDocument()
        expect(map.remove).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('falls back to static preview when MapKit reports unavailable', async () => {
      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'apple' }}
        />
      )

      expect(screen.getByTestId('mapkit-route-map')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('mapkit-trigger-unavailable'))

      expect(
        screen.getByText('Interactive map unavailable. Using static preview.')
      ).toBeInTheDocument()
      expect(screen.getByTestId('media-attachment')).toBeInTheDocument()
    })
  })

  describe('scrub highlighting changes', () => {
    it('updates active point source on GL map when highlightedElapsedSeconds changes', async () => {
      const { sources } = setupGlMock()

      const { rerender } = render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          highlightedElapsedSeconds={null}
        />
      )

      await waitFor(() => {
        expect(sources.has(MAP_ACTIVE_POINT_SOURCE_ID)).toBe(true)
      })

      const activePointSource = sources.get(MAP_ACTIVE_POINT_SOURCE_ID)!

      rerender(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          highlightedElapsedSeconds={60}
        />
      )

      await waitFor(() => {
        expect(activePointSource.setData).toHaveBeenCalledWith({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                isHiddenByPrivacy: false
              },
              geometry: {
                type: 'Point',
                coordinates: [-122.418, 37.7755]
              }
            }
          ]
        })
      })

      rerender(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          highlightedElapsedSeconds={null}
        />
      )

      await waitFor(() => {
        expect(activePointSource.setData).toHaveBeenLastCalledWith({
          type: 'FeatureCollection',
          features: []
        })
      })
    })
  })

  describe('unmount cleanup', () => {
    it('removes the map instance and cancels timers when unmounted', async () => {
      const { map } = setupGlMock()

      const { unmount } = render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )

      await waitFor(() => {
        expect(map.once).toHaveBeenCalled()
      })

      unmount()

      expect(map.remove).toHaveBeenCalled()
    })

    it('cancels initialization cleanly if unmounted before GL module resolves', async () => {
      let resolveModule: (val: unknown) => void = () => {}
      vi.mocked(loadMaplibreModule).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveModule = resolve
          })
      )

      const { unmount } = render(
        <ActivityMapPanel
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
        />
      )

      unmount()

      // Resolving after unmount must not throw or error
      await act(async () => {
        resolveModule({
          Map: vi.fn(),
          LngLatBounds: vi.fn()
        })
      })
    })

    it('renders static preview attachment when interactive is false', () => {
      const attachment = {
        id: 'map-attachment-1',
        type: 'Document' as const,
        mediaType: 'image/webp',
        name: 'Route map',
        url: 'https://activities.local/map.webp',
        width: 800,
        height: 600
      } as Attachment

      render(
        <ActivityMapPanel
          mapAttachment={attachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          interactive={false}
        />
      )

      expect(screen.getByTestId('media-attachment')).toBeInTheDocument()
      expect(
        screen.queryByRole('img', { name: 'Activity route map' })
      ).not.toBeInTheDocument()
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('renders Play button to request interactive map and triggers onRequestInteractive on click', () => {
      const onRequestInteractive = vi.fn()

      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          interactive={false}
          onRequestInteractive={onRequestInteractive}
        />
      )

      const playButton = screen.getByRole('button', {
        name: 'Load interactive route map'
      })
      expect(playButton).toBeInTheDocument()
      expect(screen.getByText('Interactive map')).toBeInTheDocument()

      fireEvent.click(playButton)
      expect(onRequestInteractive).toHaveBeenCalledTimes(1)
    })

    it('displays loading state on Play button when isRouteDataLoading is true', () => {
      const onRequestInteractive = vi.fn()

      render(
        <ActivityMapPanel
          mapAttachment={sampleAttachment}
          routeSamples={sampleRoute}
          mapProvider={{ type: 'osm' }}
          interactive={false}
          isRouteDataLoading
          onRequestInteractive={onRequestInteractive}
        />
      )

      const playButton = screen.getByRole('button', {
        name: 'Load interactive route map'
      })
      expect(playButton).toBeDisabled()
      expect(screen.getByText('Loading route…')).toBeInTheDocument()
    })
  })
})
