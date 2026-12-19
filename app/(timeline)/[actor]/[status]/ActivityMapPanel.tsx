import { Loader2, Play, Plus } from 'lucide-react'
import { type FC, useEffect, useMemo, useRef, useState } from 'react'

import type {
  FitnessRouteSample,
  FitnessRouteSegment
} from '@/lib/client/fitnessRoutes'
import { ActivityRouteMapKit } from '@/lib/components/fitness/ActivityRouteMapKit'
import { AppleMapsChip } from '@/lib/components/fitness/AppleMapsChip'
import {
  ROUTE_PRIVACY_HINT_TAP_TIMEOUT_MS,
  RoutePrivacyDescription,
  RoutePrivacyHint,
  type RoutePrivacyHintPoint,
  isHoverCapablePointer
} from '@/lib/components/fitness/RoutePrivacyHint'
import {
  type ActivityPhotoPinView,
  createActivityPhotoPinElement
} from '@/lib/components/fitness/activityPhotoPin'
import {
  findRouteSampleForElapsed,
  getRouteSamplesInRange
} from '@/lib/components/fitness/mapGeometry'
import {
  ROUTE_HIGHLIGHT_CORE_COLOR,
  ROUTE_HIGHLIGHT_CORE_RADIUS_PX,
  ROUTE_HIGHLIGHT_HALO_COLOR,
  ROUTE_HIGHLIGHT_HALO_OPACITY,
  ROUTE_HIGHLIGHT_HALO_RADIUS_PX,
  ROUTE_HIGHLIGHT_HIDDEN_CORE_COLOR
} from '@/lib/components/fitness/routeHighlightMarker'
import {
  ROUTE_CASING_COLOR,
  ROUTE_CASING_OPACITY,
  ROUTE_CASING_WIDTH_PX,
  ROUTE_HIDDEN_COLOR,
  ROUTE_HIDDEN_OPACITY,
  ROUTE_HIDDEN_WIDTH_PX,
  ROUTE_LINE_COLOR,
  ROUTE_LINE_WIDTH_PX,
  ROUTE_SELECTION_COLOR,
  ROUTE_SELECTION_OPACITY,
  ROUTE_SELECTION_WIDTH_PX
} from '@/lib/components/fitness/routeLineStyle'
import { ResizableMapContainer } from '@/lib/components/map/ResizableMapContainer'
import { Media } from '@/lib/components/posts/media'
import { Alert } from '@/lib/components/surface/Alert'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { useIsDarkTheme } from '@/lib/components/theme/useIsDarkTheme'
import type { Attachment } from '@/lib/types/domain/attachment'
import { cn } from '@/lib/utils'
import {
  type PublicMapProvider,
  buildGlProviderOptions
} from '@/lib/utils/mapProvider'

interface MapPointGeometry {
  type: 'Point'
  coordinates: [number, number]
}

interface MapLineStringGeometry {
  type: 'LineString'
  coordinates: [number, number][]
}

interface RouteLineProperties {
  isHiddenByPrivacy: boolean
}

interface MapFeature<TGeometry, TProperties = Record<string, unknown>> {
  type: 'Feature'
  properties: TProperties
  geometry: TGeometry
}

interface MapFeatureCollection<
  TGeometry,
  TProperties = Record<string, unknown>
> {
  type: 'FeatureCollection'
  features: Array<MapFeature<TGeometry, TProperties>>
}

type MapGeoJSONFeatureCollection =
  | MapFeatureCollection<MapPointGeometry>
  | MapFeatureCollection<MapLineStringGeometry, RouteLineProperties>

interface GlGeoJSONSource {
  setData: (data: MapGeoJSONFeatureCollection) => void
}

interface GlLngLatBounds {
  extend: (lngLat: [number, number]) => GlLngLatBounds
}

interface GlViewBounds {
  getWest: () => number
  getSouth: () => number
  getEast: () => number
  getNorth: () => number
}

/**
 * What a layer-scoped `mousemove`/`click` handler receives. Only `point` is
 * modelled: it is the canvas-relative pixel position, which is all the privacy
 * hint needs to anchor itself. `features` is deliberately absent — both engines
 * attach it to the shared map-level event and `delete` it the instant the
 * listener returns, so it is a trap to hold on to, and a layer-scoped handler
 * only fires when the pointer really is over that layer anyway.
 */
interface GlLayerMouseEvent {
  point: { x: number; y: number }
}

interface GlMap {
  addSource: (id: string, source: Record<string, unknown>) => void
  addLayer: (layer: Record<string, unknown>) => void
  once: (event: 'load' | 'idle', listener: () => void) => void
  /**
   * Layer-scoped pointer events. Registration is silently dropped if the layer
   * does not exist yet, so every `on` must come after its `addLayer`.
   */
  on: (
    event: 'mousemove' | 'mouseleave' | 'click',
    layerId: string,
    listener: (event: GlLayerMouseEvent) => void
  ) => void
  getCanvas: () => HTMLCanvasElement
  getSource: (id: string) => unknown
  getZoom: () => number
  getBounds: () => GlViewBounds
  fitBounds: (
    bounds: GlLngLatBounds,
    options: { padding: number; maxZoom: number; duration: number }
  ) => void
  setMinZoom: (zoom: number) => void
  setMaxBounds: (bounds: GlLngLatBounds) => void
  zoomIn: (options?: { duration?: number }) => void
  zoomOut: (options?: { duration?: number }) => void
  resize: () => void
  remove: () => void
}

// The MapLibre GL surface this panel drives — both libraries expose
// the same `Map` + `LngLatBounds` constructors, so one code path renders either.
interface GlMarker {
  setLngLat: (lngLat: [number, number]) => GlMarker
  addTo: (map: GlMap) => GlMarker
  remove: () => void
}

interface GlModule {
  Map: new (options: Record<string, unknown>) => GlMap
  LngLatBounds: new (
    sw: [number, number],
    ne: [number, number]
  ) => GlLngLatBounds
  Marker: new (options: { element: HTMLElement }) => GlMarker
}

export const MAP_ROUTE_SOURCE_ID = 'activity-route'
export const MAP_ROUTE_CASING_LAYER_ID = 'activity-route-line-casing'
export const MAP_ROUTE_HIDDEN_HIT_LAYER_ID = 'activity-route-line-hidden-hit'
export const MAP_ACTIVE_POINT_SOURCE_ID = 'activity-active-point'
export const MAP_SELECTION_SOURCE_ID = 'activity-route-selection'
// The interactive map now renders for every provider, so a style/tile failure
// (CDN outage, blocked origin, offline) must still surface the pre-generated
// static preview. `loadModule()` has its own 15s timeout, but once the GL module
// is in memory a failing style simply never fires `load` — hence the watchdog,
// matching RouteHeatmapMap.
export const MAP_LOAD_TIMEOUT_MS = 20_000
/**
 * The route image stays over the interactive map until the map has drawn its
 * framed view (`idle`), then fades out. A map that never goes idle (a tile
 * that keeps retrying) still takes over after this long.
 */
export const MAP_COVER_MAX_MS = 4_000
/** How long the route image takes to fade out once the map is drawn. */
const MAP_COVER_FADE_MS = 300

const normalizeRouteSample = (
  sample: FitnessRouteSample
): FitnessRouteSample => {
  return {
    ...sample,
    isHiddenByPrivacy: Boolean(sample.isHiddenByPrivacy)
  }
}

const normalizeRouteSegments = ({
  samples,
  segments
}: {
  samples: FitnessRouteSample[]
  segments?: FitnessRouteSegment[]
}): FitnessRouteSegment[] => {
  if (Array.isArray(segments)) {
    const normalizedSegments = segments
      .map((segment) => ({
        isHiddenByPrivacy: Boolean(segment.isHiddenByPrivacy),
        samples: Array.isArray(segment.samples)
          ? segment.samples.map((sample) => normalizeRouteSample(sample))
          : []
      }))
      .filter((segment) => segment.samples.length > 0)

    if (normalizedSegments.length > 0) {
      return normalizedSegments
    }
  }

  if (samples.length >= 2) {
    return [
      {
        isHiddenByPrivacy: false,
        samples: samples.map((sample) => normalizeRouteSample(sample))
      }
    ]
  }

  return []
}

const clampNumber = (value: number, min: number, max: number) => {
  return Math.min(Math.max(value, min), max)
}

const clampLongitude = (value: number) => {
  return clampNumber(value, -180, 180)
}

const clampLatitude = (value: number) => {
  return clampNumber(value, -85, 85)
}

interface MaxBoundsBase {
  west: number
  south: number
  east: number
  north: number
}

// The pan limit: the padded route and the fitted view (the `load` handler's
// base), widened by every photo pin, since a photo placed by its own GPS can
// sit off the route and each pin must be reachable.
const applyMaxBounds = (
  map: GlMap,
  maplibre: GlModule,
  base: MaxBoundsBase | null,
  photoPins: ActivityPhotoPinView[]
) => {
  if (!base) return
  const maxBounds = new maplibre.LngLatBounds(
    [base.west, base.south],
    [base.east, base.north]
  )
  for (const pin of photoPins) {
    maxBounds.extend([
      clampLongitude(pin.longitude),
      clampLatitude(pin.latitude)
    ])
  }
  map.setMaxBounds(maxBounds)
}

const getRouteBoundsCoordinates = (samples: FitnessRouteSample[]) => {
  const initial = samples[0]
  let west = initial.lng
  let east = initial.lng
  let south = initial.lat
  let north = initial.lat

  for (let index = 1; index < samples.length; index += 1) {
    west = Math.min(west, samples[index].lng)
    east = Math.max(east, samples[index].lng)
    south = Math.min(south, samples[index].lat)
    north = Math.max(north, samples[index].lat)
  }

  return {
    west,
    east,
    south,
    north
  }
}

export interface ActivityMapPanelProps {
  mapAttachment?: Attachment
  routeSamples?: FitnessRouteSample[]
  routeSegments?: FitnessRouteSegment[]
  highlightedElapsedSeconds?: number | null
  /** A picked lap or climb, drawn as a band under that stretch of route. */
  highlightedRange?: { startSeconds: number; endSeconds: number } | null
  /** Passed to the map's container: size it by aspect ratio until resized. */
  aspectClassName?: string
  mapProvider: PublicMapProvider
  /**
   * The route data failed to load: the map stays its image. The caller says
   * so (the activity page shows one alert above its sections).
   */
  routeDataError?: string | null
  isRouteDataLoading?: boolean
  interactive?: boolean
  /**
   * Whether the panel announces the route load in a polite `sr-only` status
   * (default). A screen that already announces the same fetch elsewhere turns
   * it off, so one load is one announcement.
   */
  announceLoading?: boolean
  /**
   * Whether `mapAttachment` is a picture of the route being drawn, so it may
   * cover the interactive map while that draws (default). The activity page
   * turns it off once another recording than the one the page arrived with is
   * on screen, since the status's image shows the first recording's route.
   */
  coverWhileDrawing?: boolean
  onRequestInteractive?: () => void
  onOpenMap?: () => void
  /** The post's photos the viewer may see, drawn as thumbnail pins. */
  photoPins?: ActivityPhotoPinView[]
  /** Opens a pinned photo in the post's media viewer. */
  onOpenPhoto?: (attachmentId: string) => void
}

const NO_PHOTO_PINS: ActivityPhotoPinView[] = []
const EMPTY_ROUTE_SAMPLES: FitnessRouteSample[] = []
const EMPTY_ROUTE_SEGMENTS: FitnessRouteSegment[] = []

export const ActivityMapPanel: FC<ActivityMapPanelProps> = ({
  mapAttachment,
  routeSamples = EMPTY_ROUTE_SAMPLES,
  routeSegments = EMPTY_ROUTE_SEGMENTS,
  highlightedElapsedSeconds = null,
  highlightedRange = null,
  aspectClassName,
  mapProvider,
  routeDataError = null,
  isRouteDataLoading = false,
  interactive = true,
  announceLoading = true,
  coverWhileDrawing = true,
  onRequestInteractive,
  onOpenMap,
  photoPins = NO_PHOTO_PINS,
  onOpenPhoto
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<GlMap | null>(null)
  // The loaded GL module and whether its map has loaded, for the photo pins.
  const glModuleRef = useRef<GlModule | null>(null)
  const [isGlMapLoaded, setIsGlMapLoaded] = useState(false)
  const onOpenPhotoRef = useRef(onOpenPhoto)
  useEffect(() => {
    onOpenPhotoRef.current = onOpenPhoto
  }, [onOpenPhoto])
  // Read by the map's `load` handler, which lets the reader pan to every pin.
  const photoPinsRef = useRef(photoPins)
  // The pan limit before the pins widen it, set when the map loads.
  const baseMaxBoundsRef = useRef<MaxBoundsBase | null>(null)
  useEffect(() => {
    photoPinsRef.current = photoPins
  }, [photoPins])
  const [mapLoadError, setMapLoadError] = useState<string | null>(null)
  // The interactive map has drawn its first framed view, so the route image
  // laid over it can fade out; then it is taken away.
  const [isInteractiveMapDrawn, setIsInteractiveMapDrawn] = useState(false)
  const [isCoverGone, setIsCoverGone] = useState(false)
  // Anchor for the "hidden from other viewers" hint, set while the pointer is
  // over a green segment. The GL engines hit-test their own layers, so this is
  // just the pixel they report; the Apple renderer does the same thing
  // geometrically inside ActivityRouteMapKit.
  const [privacyHintPoint, setPrivacyHintPoint] =
    useState<RoutePrivacyHintPoint | null>(null)
  // A tap has no pointer-leave to close the hint, so it retires on a timer.
  const privacyHintTimeoutRef = useRef<number | undefined>(undefined)

  const normalizedRouteSamples = useMemo(
    () => (routeSamples ?? []).map(normalizeRouteSample),
    [routeSamples]
  )

  const normalizedRouteSegments = useMemo(
    () =>
      normalizeRouteSegments({
        samples: normalizedRouteSamples,
        segments: routeSegments
      }),
    [normalizedRouteSamples, routeSegments]
  )

  const drawableRouteSegments = useMemo(
    () =>
      normalizedRouteSegments.filter((segment) => segment.samples.length >= 2),
    [normalizedRouteSegments]
  )
  const routeSamplesForBounds = useMemo(
    () => drawableRouteSegments.flatMap((segment) => segment.samples),
    [drawableRouteSegments]
  )
  const hasHiddenPrivacySegments = useMemo(
    () => drawableRouteSegments.some((segment) => segment.isHiddenByPrivacy),
    [drawableRouteSegments]
  )

  // Keyed on the descriptor's fields (not its object identity) so an inline prop
  // literal doesn't tear the map down on every parent render. Apple renders
  // through MapKit JS, not a GL engine, so it has no GL provider descriptor.
  // A theme change redraws the map on the matching basemap.
  const isDark = useIsDarkTheme()
  const providerType = mapProvider.type
  const glProvider = useMemo(
    () =>
      mapProvider.type === 'apple'
        ? null
        : buildGlProviderOptions(mapProvider, 'outdoors', {
            dark: isDark
          }),
    [providerType, isDark]
  )

  // Every provider now renders a real, interactive map — the pre-generated
  // static image stays as the fallback for a map that fails to load.
  const shouldRenderInteractiveMap =
    interactive &&
    drawableRouteSegments.length > 0 &&
    !routeDataError &&
    !mapLoadError

  const routeFeatureCollection = useMemo(
    (): MapFeatureCollection<MapLineStringGeometry, RouteLineProperties> => ({
      type: 'FeatureCollection',
      features: drawableRouteSegments.map((segment) => ({
        type: 'Feature',
        properties: {
          isHiddenByPrivacy: segment.isHiddenByPrivacy
        },
        geometry: {
          type: 'LineString',
          coordinates: segment.samples.map((sample) => [sample.lng, sample.lat])
        }
      }))
    }),
    [drawableRouteSegments]
  )

  const selectionStart = highlightedRange?.startSeconds
  const selectionEnd = highlightedRange?.endSeconds
  const selectionFeatureCollection = useMemo(
    (): MapFeatureCollection<MapLineStringGeometry, RouteLineProperties> => ({
      type: 'FeatureCollection',
      features:
        typeof selectionStart === 'number' && typeof selectionEnd === 'number'
          ? getRouteSamplesInRange(drawableRouteSegments, {
              startSeconds: selectionStart,
              endSeconds: selectionEnd
            }).map((samples) => ({
              type: 'Feature',
              properties: { isHiddenByPrivacy: false },
              geometry: {
                type: 'LineString',
                coordinates: samples.map((sample) => [sample.lng, sample.lat])
              }
            }))
          : []
    }),
    [drawableRouteSegments, selectionStart, selectionEnd]
  )
  // Read by the map's `load` handler, so a range picked while the map was
  // still loading is drawn as soon as the layer exists.
  const selectionFeatureCollectionRef = useRef(selectionFeatureCollection)
  useEffect(() => {
    selectionFeatureCollectionRef.current = selectionFeatureCollection
  }, [selectionFeatureCollection])

  const activeSample = useMemo(() => {
    if (!shouldRenderInteractiveMap) return null
    if (typeof highlightedElapsedSeconds !== 'number') return null
    return findRouteSampleForElapsed(
      normalizedRouteSamples,
      highlightedElapsedSeconds
    )
  }, [
    highlightedElapsedSeconds,
    normalizedRouteSamples,
    shouldRenderInteractiveMap
  ])

  useEffect(() => {
    if (
      !glProvider ||
      !shouldRenderInteractiveMap ||
      !mapContainerRef.current
    ) {
      mapRef.current?.remove()
      mapRef.current = null
      return
    }

    let cancelled = false
    let loadWatchdog: number | undefined
    let coverTimeout: number | undefined
    let resizeObserver: ResizeObserver | undefined

    const clearLoadWatchdog = () => {
      if (loadWatchdog === undefined) return
      window.clearTimeout(loadWatchdog)
      loadWatchdog = undefined
    }

    const failToStaticPreview = () => {
      if (cancelled) return
      clearLoadWatchdog()
      window.clearTimeout(coverTimeout)
      resizeObserver?.disconnect()
      resizeObserver = undefined
      mapRef.current?.remove()
      mapRef.current = null
      setMapLoadError('Interactive map unavailable. Using static preview.')
    }

    const initializeMap = async () => {
      try {
        const maplibre = (await glProvider.loadModule()) as GlModule
        if (cancelled || !mapContainerRef.current) return
        glModuleRef.current = maplibre

        setMapLoadError(null)

        const map = new maplibre.Map({
          container: mapContainerRef.current,
          attributionControl: false,
          // style comes from the resolved provider.
          ...glProvider.mapOptions
        })

        mapRef.current = map

        if (typeof ResizeObserver !== 'undefined' && mapContainerRef.current) {
          resizeObserver = new ResizeObserver(() => {
            mapRef.current?.resize()
          })
          resizeObserver.observe(mapContainerRef.current)
        }

        // A style/tile failure never fires `load`; fall back rather than leave an
        // empty container behind. Deliberately watchdog-only, matching
        // RouteHeatmapMap: GL's `error` event is not a fatal-only channel (it also
        // fires for a single missing tile, a failed sprite/glyph fetch, or a
        // request aborted while panning), so treating it as fatal would tear down
        // a working, fully rendered map.
        loadWatchdog = window.setTimeout(
          failToStaticPreview,
          MAP_LOAD_TIMEOUT_MS
        )

        map.once('load', () => {
          clearLoadWatchdog()
          if (cancelled || !mapRef.current) return

          // Added first so it is drawn under the route and its casing.
          map.addSource(MAP_SELECTION_SOURCE_ID, {
            type: 'geojson',
            data: selectionFeatureCollectionRef.current
          })

          map.addLayer({
            id: 'activity-route-selection',
            type: 'line',
            source: MAP_SELECTION_SOURCE_ID,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': ROUTE_SELECTION_COLOR,
              'line-width': ROUTE_SELECTION_WIDTH_PX,
              'line-opacity': ROUTE_SELECTION_OPACITY
            }
          })

          map.addSource(MAP_ROUTE_SOURCE_ID, {
            type: 'geojson',
            data: routeFeatureCollection
          })

          // The casing goes in first so it sits under both lines: one white
          // halo under the whole trace, visible and hidden stretches alike.
          map.addLayer({
            id: MAP_ROUTE_CASING_LAYER_ID,
            type: 'line',
            source: MAP_ROUTE_SOURCE_ID,
            paint: {
              'line-color': ROUTE_CASING_COLOR,
              'line-width': ROUTE_CASING_WIDTH_PX,
              'line-opacity': ROUTE_CASING_OPACITY
            }
          })

          map.addLayer({
            id: 'activity-route-line-visible',
            type: 'line',
            source: MAP_ROUTE_SOURCE_ID,
            filter: ['==', ['get', 'isHiddenByPrivacy'], false],
            paint: {
              'line-color': ROUTE_LINE_COLOR,
              'line-width': ROUTE_LINE_WIDTH_PX
            }
          })

          map.addLayer({
            id: 'activity-route-line-hidden',
            type: 'line',
            source: MAP_ROUTE_SOURCE_ID,
            filter: ['==', ['get', 'isHiddenByPrivacy'], true],
            paint: {
              'line-color': ROUTE_HIDDEN_COLOR,
              'line-width': ROUTE_HIDDEN_WIDTH_PX,
              'line-opacity': ROUTE_HIDDEN_OPACITY
            }
          })

          // Invisible, fat hit target for the privacy hint. A GL line's hit
          // test is its own `line-width/2` per side, so the 4px green line is a
          // ±2px target — unhittable in practice. Opacity is not consulted by
          // the hit test, so a zero-opacity 24px twin is hoverable while
          // drawing nothing. It must exist before any listener names it:
          // registration against a missing layer is dropped in silence.
          map.addLayer({
            id: MAP_ROUTE_HIDDEN_HIT_LAYER_ID,
            type: 'line',
            source: MAP_ROUTE_SOURCE_ID,
            filter: ['==', ['get', 'isHiddenByPrivacy'], true],
            paint: {
              'line-color': '#16a34a',
              'line-width': 24,
              'line-opacity': 0
            }
          })

          const showPrivacyHint = (event: GlLayerMouseEvent) => {
            window.clearTimeout(privacyHintTimeoutRef.current)
            privacyHintTimeoutRef.current = undefined
            setPrivacyHintPoint({ x: event.point.x, y: event.point.y })
          }

          map.on('mousemove', MAP_ROUTE_HIDDEN_HIT_LAYER_ID, (event) => {
            showPrivacyHint(event)
            map.getCanvas().style.cursor = 'help'
          })

          map.on('mouseleave', MAP_ROUTE_HIDDEN_HIT_LAYER_ID, () => {
            window.clearTimeout(privacyHintTimeoutRef.current)
            privacyHintTimeoutRef.current = undefined
            setPrivacyHintPoint(null)
            map.getCanvas().style.cursor = ''
          })

          // Touch: a tap fires `click` but never `mouseleave`, so the hint
          // closes itself. `click` fires for a mouse press too, though, and
          // arming the timer there would yank the hint away mid-hover — so
          // where hover exists, `mouseleave` is left to govern.
          map.on('click', MAP_ROUTE_HIDDEN_HIT_LAYER_ID, (event) => {
            setPrivacyHintPoint({ x: event.point.x, y: event.point.y })
            window.clearTimeout(privacyHintTimeoutRef.current)
            privacyHintTimeoutRef.current = undefined
            if (isHoverCapablePointer()) return
            privacyHintTimeoutRef.current = window.setTimeout(() => {
              setPrivacyHintPoint(null)
            }, ROUTE_PRIVACY_HINT_TAP_TIMEOUT_MS)
          })

          map.addSource(MAP_ACTIVE_POINT_SOURCE_ID, {
            type: 'geojson',
            data: {
              type: 'FeatureCollection',
              features: []
            }
          })

          // Geometry and colours come from the shared highlight-marker module so
          // the Apple MapKit annotation draws the identical dot.
          map.addLayer({
            id: 'activity-active-point-ring',
            type: 'circle',
            source: MAP_ACTIVE_POINT_SOURCE_ID,
            paint: {
              'circle-radius': ROUTE_HIGHLIGHT_HALO_RADIUS_PX,
              'circle-color': ROUTE_HIGHLIGHT_HALO_COLOR,
              'circle-opacity': ROUTE_HIGHLIGHT_HALO_OPACITY
            }
          })

          map.addLayer({
            id: 'activity-active-point-core',
            type: 'circle',
            source: MAP_ACTIVE_POINT_SOURCE_ID,
            paint: {
              'circle-radius': ROUTE_HIGHLIGHT_CORE_RADIUS_PX,
              'circle-color': [
                'case',
                ['==', ['get', 'isHiddenByPrivacy'], true],
                ROUTE_HIGHLIGHT_HIDDEN_CORE_COLOR,
                ROUTE_HIGHLIGHT_CORE_COLOR
              ]
            }
          })

          const routeBoundsCoordinates = getRouteBoundsCoordinates(
            routeSamplesForBounds
          )
          const routeBounds = new maplibre.LngLatBounds(
            [routeBoundsCoordinates.west, routeBoundsCoordinates.south],
            [routeBoundsCoordinates.east, routeBoundsCoordinates.north]
          )

          map.fitBounds(routeBounds, {
            padding: 28,
            maxZoom: 16,
            duration: 0
          })

          // Keep full route visible as the widest zoom-out level.
          map.setMinZoom(map.getZoom())

          const lngSpan = Math.max(
            routeBoundsCoordinates.east - routeBoundsCoordinates.west,
            0.005
          )
          const latSpan = Math.max(
            routeBoundsCoordinates.north - routeBoundsCoordinates.south,
            0.005
          )
          const lngPadding = Math.max(lngSpan * 0.2, 0.002)
          const latPadding = Math.max(latSpan * 0.2, 0.002)

          // Limit panning to the route vicinity. The limit also takes in the
          // fitted view: in a frame much wider (or taller) than the route, as
          // the 16:9 map on a phone is, that view reaches past the padded
          // route box, and bounds smaller than the view make the map zoom in
          // until the view fits inside them, cutting the route off.
          const fittedView = map.getBounds()
          baseMaxBoundsRef.current = {
            west: Math.min(
              clampLongitude(routeBoundsCoordinates.west - lngPadding),
              clampLongitude(fittedView.getWest())
            ),
            south: Math.min(
              clampLatitude(routeBoundsCoordinates.south - latPadding),
              clampLatitude(fittedView.getSouth())
            ),
            east: Math.max(
              clampLongitude(routeBoundsCoordinates.east + lngPadding),
              clampLongitude(fittedView.getEast())
            ),
            north: Math.max(
              clampLatitude(routeBoundsCoordinates.north + latPadding),
              clampLatitude(fittedView.getNorth())
            )
          }
          applyMaxBounds(
            map,
            maplibre,
            baseMaxBoundsRef.current,
            photoPinsRef.current
          )

          // The framed view's tiles are drawn: hand over from the image.
          const markDrawn = () => {
            window.clearTimeout(coverTimeout)
            if (!cancelled) setIsInteractiveMapDrawn(true)
          }
          map.once('idle', markDrawn)
          coverTimeout = window.setTimeout(markDrawn, MAP_COVER_MAX_MS)
          setIsGlMapLoaded(true)
        })
      } catch (_error) {
        failToStaticPreview()
      }
    }

    void initializeMap()

    return () => {
      cancelled = true
      clearLoadWatchdog()
      window.clearTimeout(coverTimeout)
      resizeObserver?.disconnect()
      resizeObserver = undefined
      mapRef.current?.remove()
      mapRef.current = null
      // `remove()` takes the map's listeners with it, but not React state: the
      // effect re-runs whenever the route changes, and a hint left standing
      // would point at geometry that no longer exists.
      window.clearTimeout(privacyHintTimeoutRef.current)
      privacyHintTimeoutRef.current = undefined
      setPrivacyHintPoint(null)
      baseMaxBoundsRef.current = null
      setIsGlMapLoaded(false)
    }
  }, [
    glProvider,
    routeFeatureCollection,
    routeSamplesForBounds,
    shouldRenderInteractiveMap
  ])

  useEffect(() => {
    if (!shouldRenderInteractiveMap) return

    const map = mapRef.current
    if (!map) return

    const source = map.getSource(MAP_ACTIVE_POINT_SOURCE_ID) as
      GlGeoJSONSource | undefined
    if (!source) return

    if (!activeSample) {
      source.setData({
        type: 'FeatureCollection',
        features: []
      })
      return
    }

    source.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {
            isHiddenByPrivacy: Boolean(activeSample.isHiddenByPrivacy)
          },
          geometry: {
            type: 'Point',
            coordinates: [activeSample.lng, activeSample.lat]
          }
        }
      ]
    })
  }, [activeSample, shouldRenderInteractiveMap])

  useEffect(() => {
    if (!shouldRenderInteractiveMap) return
    const source = mapRef.current?.getSource(MAP_SELECTION_SOURCE_ID) as
      GlGeoJSONSource | undefined
    source?.setData(selectionFeatureCollection)
  }, [selectionFeatureCollection, shouldRenderInteractiveMap])

  // The cover only ever covers the first interactive map of the recording the
  // page arrived with: once that map is taken down (a fall back to the static
  // preview) or another recording is picked, it does not come back.
  const hasShownInteractiveMapRef = useRef(false)
  useEffect(() => {
    if (!coverWhileDrawing) {
      setIsCoverGone(true)
    } else if (shouldRenderInteractiveMap) {
      hasShownInteractiveMapRef.current = true
    } else if (hasShownInteractiveMapRef.current) {
      setIsCoverGone(true)
    }
  }, [coverWhileDrawing, shouldRenderInteractiveMap])

  useEffect(() => {
    if (!isInteractiveMapDrawn) return
    const timeout = window.setTimeout(
      () => setIsCoverGone(true),
      MAP_COVER_FADE_MS
    )
    return () => window.clearTimeout(timeout)
  }, [isInteractiveMapDrawn])

  // The photo pins, as DOM markers above the route's layers. Pins that
  // arrive after the load (a cover lifting, a refresh) widen the pan limit
  // here, so every pin stays reachable.
  useEffect(() => {
    const map = mapRef.current
    const maplibre = glModuleRef.current
    if (!isGlMapLoaded || !map || !maplibre) return
    applyMaxBounds(map, maplibre, baseMaxBoundsRef.current, photoPins)
    if (photoPins.length === 0) return

    const markers = photoPins.map((pin) =>
      new maplibre.Marker({
        element: createActivityPhotoPinElement(pin, () =>
          onOpenPhotoRef.current?.(pin.attachmentId)
        )
      })
        .setLngLat([pin.longitude, pin.latitude])
        .addTo(map)
    )
    return () => {
      for (const marker of markers) marker.remove()
    }
  }, [isGlMapLoaded, photoPins])

  useEffect(() => {
    return () => {
      if (privacyHintTimeoutRef.current !== undefined) {
        window.clearTimeout(privacyHintTimeoutRef.current)
        privacyHintTimeoutRef.current = undefined
      }
      mapRef.current?.remove()
      mapRef.current = null
    }
  }, [])

  return (
    <ResizableMapContainer
      defaultHeight={288}
      expandedHeight={560}
      minHeight={200}
      maxHeight={800}
      showQuickToggle
      aspectClassName={aspectClassName}
      className="relative overflow-hidden rounded-lg border bg-muted"
    >
      {shouldRenderInteractiveMap && !glProvider ? (
        <ActivityRouteMapKit
          routeSegments={drawableRouteSegments}
          routeSamples={normalizedRouteSamples}
          highlightedElapsedSeconds={highlightedElapsedSeconds}
          highlightedRange={highlightedRange}
          onUnavailable={() =>
            setMapLoadError(
              'Interactive map unavailable. Using static preview.'
            )
          }
          onDrawn={() => setIsInteractiveMapDrawn(true)}
          photoPins={photoPins}
          onOpenPhoto={onOpenPhoto}
        />
      ) : shouldRenderInteractiveMap ? (
        <div
          ref={mapContainerRef}
          role="img"
          aria-label="Activity route map"
          className="h-full w-full"
        />
      ) : mapAttachment ? (
        <>
          <button
            type="button"
            onClick={onOpenMap}
            className="block h-full w-full cursor-pointer"
            aria-label="Open enlarged route map"
          >
            <Media
              attachment={mapAttachment}
              className="h-full w-full object-cover"
              loading="eager"
              fetchPriority="high"
            />
          </button>
          {/* Apple bakes its logo into the lower-left corner of the stored
              snapshot, and `object-cover` in a frame wider than the image's
              4:3 crops that corner off. The attribution has to stay visible, so
              the same chip the interactive Apple map shows is drawn here, in
              the corner the logo was cut from. The crop itself is left alone:
              moving it to the bottom would trade the logo for the route. */}
          {mapProvider.type === 'apple' ? (
            <AppleMapsChip className="bottom-3 left-3" />
          ) : null}
        </>
      ) : interactive && isRouteDataLoading ? (
        // No stored image to show while the route loads (its snapshot failed
        // or was never made): the frame itself shows it is on its way.
        <SkeletonBar className="h-full w-full rounded-none" />
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          Map preview unavailable
        </div>
      )}

      {/* The route image the page arrived with stays over the interactive map
          while it draws, then fades out: no empty frame, no jump. It is the
          same picture the static preview shows, so it is hidden from assistive
          tech (the map below carries the label). */}
      {shouldRenderInteractiveMap &&
      mapAttachment &&
      coverWhileDrawing &&
      !isCoverGone ? (
        <div
          aria-hidden="true"
          data-testid="route-map-cover"
          className={cn(
            'pointer-events-none absolute inset-0 motion-safe:transition-opacity motion-safe:duration-300',
            isInteractiveMapDrawn && 'opacity-0'
          )}
        >
          {/* The stored image is always the light basemap. On a dark page it
              is dimmed, so the frame does not flash bright before the dark
              map draws over it. */}
          <Media
            attachment={mapAttachment}
            className="h-full w-full object-cover dark:brightness-[0.55]"
            loading="eager"
            fetchPriority="high"
          />
          {/* The stored Apple snapshot loses its baked-in logo to the same
              crop as the static preview, so it carries the same chip. */}
          {mapProvider.type === 'apple' ? (
            <AppleMapsChip className="bottom-3 left-3" />
          ) : null}
        </div>
      ) : null}

      {shouldRenderInteractiveMap ? (
        <>
          {/* The Apple branch draws its own +/− inside ActivityRouteMapKit. */}
          {glProvider ? (
            <div className="absolute left-3 top-3 flex flex-col overflow-hidden rounded-sm border border-input bg-background/95">
              <button
                type="button"
                onClick={() => {
                  mapRef.current?.zoomIn({ duration: 250 })
                }}
                className="flex size-8 items-center justify-center text-foreground hover:bg-muted"
                aria-label="Zoom in map"
              >
                <Plus className="size-4" />
              </button>
              <div className="h-px bg-border" />
              <button
                type="button"
                onClick={() => {
                  mapRef.current?.zoomOut({ duration: 250 })
                }}
                className="flex size-8 items-center justify-center text-foreground hover:bg-muted shadow-[inset_0_-2px_0_var(--control-edge)]"
                aria-label="Zoom out map"
              >
                <span className="text-base leading-none">-</span>
              </button>
            </div>
          ) : null}
          {/* The Apple renderer positions its own hint (it hit-tests the route
              geometrically); this one is for the GL branch. */}
          {glProvider ? (
            <RoutePrivacyHint
              point={privacyHintPoint}
              containerSize={
                mapContainerRef.current
                  ? {
                      width: mapContainerRef.current.clientWidth,
                      height: mapContainerRef.current.clientHeight
                    }
                  : null
              }
            />
          ) : null}
          <RoutePrivacyDescription
            hasHiddenSegments={hasHiddenPrivacySegments}
          />
        </>
      ) : onRequestInteractive ? (
        <button
          type="button"
          onClick={onRequestInteractive}
          disabled={isRouteDataLoading}
          className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-sm border border-primary-edge bg-primary-fill px-3 py-2 text-xs font-semibold text-primary-foreground shadow-[inset_0_-2px_0_var(--primary-edge)] transition-all hover:bg-primary-fill-hover active:scale-95 disabled:opacity-60"
          aria-label="Load interactive route map"
        >
          {isRouteDataLoading ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              <span>Loading route…</span>
            </>
          ) : (
            <>
              <Play className="size-4 fill-current" />
              <span>Interactive map</span>
            </>
          )}
        </button>
      ) : onOpenMap && mapAttachment && !isRouteDataLoading ? (
        // Hidden while the route loads: the image is already a button that
        // opens it, and the interactive map is about to take its place.
        <button
          type="button"
          onClick={onOpenMap}
          className="absolute bottom-3 right-3 inline-flex size-11 items-center justify-center rounded-sm border border-primary-edge bg-primary-fill text-primary-foreground shadow-[inset_0_-2px_0_var(--primary-edge)]"
          aria-label="Open route map image"
        >
          <Play className="size-5" />
        </button>
      ) : null}

      {/* No visible loading mark: the route image is complete content while
          the route loads. The status stays mounted so its text change is read
          out. */}
      {interactive && announceLoading ? (
        <span role="status" className="sr-only">
          {!shouldRenderInteractiveMap && isRouteDataLoading
            ? 'Loading interactive route'
            : ''}
        </span>
      ) : null}

      {/* A route-data failure is said once, above the page's sections; the
          map keeps its image. Only a map that failed to draw says so here. */}
      {interactive && mapLoadError ? (
        <Alert
          tone="warning"
          title={mapLoadError}
          className="absolute left-3 right-14 top-3 px-3 py-2 shadow-sm"
        />
      ) : null}
    </ResizableMapContainer>
  )
}
