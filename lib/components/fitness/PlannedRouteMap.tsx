'use client'

import { FC, useEffect, useRef, useState } from 'react'

import { PlannedRouteZoomControls } from '@/lib/components/fitness/PlannedRouteZoomControls'
import {
  DEFAULT_ROUTE_MAP_VIEW,
  type PlannedRouteMapLine,
  type PlannedRouteMapProps,
  ROUTE_MAP_TAP_TOLERANCE_PX,
  type RouteMapPoint,
  getRouteMapBounds,
  getRouteMapFramePoints
} from '@/lib/components/fitness/plannedRouteMapTypes'
import { createRouteMarkerElement } from '@/lib/components/fitness/plannedRouteMarker'
import {
  ROUTE_CASING_COLOR,
  ROUTE_CASING_OPACITY,
  ROUTE_CASING_WIDTH_PX,
  ROUTE_DASH_PATTERN,
  ROUTE_LINE_COLOR,
  ROUTE_LINE_WIDTH_PX,
  ROUTE_PENDING_COLOR,
  ROUTE_PENDING_WIDTH_PX
} from '@/lib/components/fitness/routeLineStyle'
import { MapLoadingOverlay } from '@/lib/components/map/MapLoadingOverlay'
import { cn } from '@/lib/utils'
import type { GlProviderOptions } from '@/lib/utils/mapProvider'

// The Mapbox GL / MapLibre GL surface this map drives; both libraries share it.
interface GlClickEvent {
  lngLat: RouteMapPoint
  originalEvent: { clientX: number; clientY: number }
}

interface GlMarker {
  setLngLat: (lngLat: [number, number]) => GlMarker
  addTo: (map: GlMap) => GlMarker
  remove: () => void
  on: (event: 'dragstart' | 'dragend', listener: () => void) => GlMarker
  getLngLat: () => RouteMapPoint
}

interface GlMap {
  on(event: 'load', listener: () => void): void
  on(event: 'click', listener: (event: GlClickEvent) => void): void
  remove: () => void
  resize: () => void
  addControl: (control: unknown) => void
  addSource: (id: string, source: unknown) => void
  addLayer: (layer: unknown) => void
  getSource: (id: string) => { setData: (data: unknown) => void } | undefined
  getZoom: () => number
  easeTo: (options: Record<string, unknown>) => void
  fitBounds: (
    bounds: [[number, number], [number, number]],
    options?: Record<string, unknown>
  ) => void
  zoomIn: (options?: { duration?: number }) => void
  zoomOut: (options?: { duration?: number }) => void
}

export interface PlannedRouteGlModule {
  Map: new (options: Record<string, unknown>) => GlMap
  Marker: new (options: {
    element: HTMLElement
    draggable?: boolean
  }) => GlMarker
  AttributionControl: new (options: {
    compact: boolean
    customAttribution?: string
  }) => unknown
}

const SOURCE_ID = 'planned-route'
const MAPLIBRE_CREDIT_SELECTOR = '.maplibregl-ctrl-attrib'
// A style or tile failure never fires `load`; report it instead of loading forever.
export const PLANNED_ROUTE_MAP_LOAD_TIMEOUT_MS = 20_000
const EARTH_CIRCUMFERENCE_M = 40075016.686
const FOCUS_ZOOM = 14

const toFeatureCollection = (lines: PlannedRouteMapLine[]) => ({
  type: 'FeatureCollection',
  features: lines
    // A one-point LineString is invalid GeoJSON.
    .filter((line) => line.points.length >= 2)
    .map((line) => ({
      type: 'Feature',
      properties: { style: line.style },
      geometry: {
        type: 'LineString',
        coordinates: line.points.map((point) => [point.lng, point.lat])
      }
    }))
})

// GL's zoom is over a 512px world, so one pixel covers this many metres.
const metresPerPixel = (lat: number, zoom: number) =>
  (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom)

const frameRoute = (map: GlMap, points: RouteMapPoint[], duration: number) => {
  if (points.length === 0) return
  const bounds = getRouteMapBounds(points)
  if (bounds.minLat === bounds.maxLat && bounds.minLng === bounds.maxLng) {
    map.easeTo({
      center: [bounds.minLng, bounds.minLat],
      zoom: FOCUS_ZOOM,
      duration
    })
    return
  }
  map.fitBounds(
    [
      [bounds.minLng, bounds.minLat],
      [bounds.maxLng, bounds.maxLat]
    ],
    { padding: 48, maxZoom: 16, duration }
  )
}

/**
 * The planned route on a Mapbox GL / MapLibre GL map: the route as GeoJSON line
 * layers, the waypoints as (optionally draggable) DOM markers. Created once;
 * prop changes update the source and markers, never the map.
 */
export const PlannedRouteMap: FC<
  PlannedRouteMapProps & { glProvider: GlProviderOptions }
> = ({
  lines,
  markers,
  editable = false,
  focus = null,
  ariaLabel,
  onTap,
  onMarkerDragEnd,
  onUnavailable,
  className,
  glProvider
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<GlMap | null>(null)
  const glRef = useRef<PlannedRouteGlModule | null>(null)
  const markerInstancesRef = useRef<GlMarker[]>([])
  const isDraggingRef = useRef(false)
  const [isReady, setIsReady] = useState(false)

  // Latest props for the handlers and the mount-once create effect.
  const linesRef = useRef(lines)
  const markersRef = useRef(markers)
  const onTapRef = useRef(onTap)
  const onMarkerDragEndRef = useRef(onMarkerDragEnd)
  const onUnavailableRef = useRef(onUnavailable)
  const glProviderRef = useRef(glProvider)
  // The focus present at mount is covered by the first-load framing.
  const appliedFocusNonceRef = useRef(focus?.nonce)
  useEffect(() => {
    linesRef.current = lines
    markersRef.current = markers
    onTapRef.current = onTap
    onMarkerDragEndRef.current = onMarkerDragEnd
    onUnavailableRef.current = onUnavailable
  }, [lines, markers, onTap, onMarkerDragEnd, onUnavailable])

  useEffect(() => {
    let cancelled = false
    let loadWatchdog: ReturnType<typeof setTimeout> | undefined
    let resizeObserver: ResizeObserver | undefined
    const fail = () => {
      if (!cancelled) onUnavailableRef.current?.()
    }

    // MapLibre's compact control opens itself for the first view; fold it to
    // the "i" button, as `RegionMap` does. Mapbox's starts folded.
    const foldMaplibreCredit = () =>
      mapContainerRef.current
        ?.querySelector(MAPLIBRE_CREDIT_SELECTOR)
        ?.classList.remove('maplibregl-compact-show')

    glProviderRef.current
      .loadModule()
      .then((module) => {
        const container = mapContainerRef.current
        if (cancelled || !container) return
        const gl = module as PlannedRouteGlModule

        const map = new gl.Map({
          container,
          attributionControl: false,
          center: [DEFAULT_ROUTE_MAP_VIEW.lng, DEFAULT_ROUTE_MAP_VIEW.lat],
          zoom: DEFAULT_ROUTE_MAP_VIEW.zoom,
          ...glProviderRef.current.mapOptions
        })
        mapRef.current = map
        glRef.current = gl
        map.addControl(
          new gl.AttributionControl({
            compact: true,
            customAttribution: glProviderRef.current.customAttribution
          })
        )
        foldMaplibreCredit()

        loadWatchdog = setTimeout(fail, PLANNED_ROUTE_MAP_LOAD_TIMEOUT_MS)

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => mapRef.current?.resize())
          resizeObserver.observe(container)
        }

        map.on('click', (event) => {
          const { lat, lng } = event.lngLat
          onTapRef.current?.({
            point: { lat, lng },
            toleranceMeters:
              ROUTE_MAP_TAP_TOLERANCE_PX * metresPerPixel(lat, map.getZoom()),
            client: {
              x: event.originalEvent.clientX,
              y: event.originalEvent.clientY
            }
          })
        })

        map.on('load', () => {
          if (cancelled) return
          clearTimeout(loadWatchdog)
          try {
            foldMaplibreCredit()
            map.resize()
            map.addSource(SOURCE_ID, {
              type: 'geojson',
              data: toFeatureCollection(linesRef.current)
            })
            // The casing goes first so it sits under every drawn stretch.
            map.addLayer({
              id: 'planned-route-casing',
              type: 'line',
              source: SOURCE_ID,
              filter: ['!=', ['get', 'style'], 'pending'],
              paint: {
                'line-color': ROUTE_CASING_COLOR,
                'line-width': ROUTE_CASING_WIDTH_PX,
                'line-opacity': ROUTE_CASING_OPACITY
              }
            })
            map.addLayer({
              id: 'planned-route-solid',
              type: 'line',
              source: SOURCE_ID,
              filter: ['==', ['get', 'style'], 'solid'],
              paint: {
                'line-color': ROUTE_LINE_COLOR,
                'line-width': ROUTE_LINE_WIDTH_PX
              }
            })
            map.addLayer({
              id: 'planned-route-dashed',
              type: 'line',
              source: SOURCE_ID,
              filter: ['==', ['get', 'style'], 'dashed'],
              paint: {
                'line-color': ROUTE_LINE_COLOR,
                'line-width': ROUTE_LINE_WIDTH_PX,
                'line-dasharray': ROUTE_DASH_PATTERN
              }
            })
            map.addLayer({
              id: 'planned-route-pending',
              type: 'line',
              source: SOURCE_ID,
              filter: ['==', ['get', 'style'], 'pending'],
              paint: {
                'line-color': ROUTE_PENDING_COLOR,
                'line-width': ROUTE_PENDING_WIDTH_PX
              }
            })
            frameRoute(
              map,
              getRouteMapFramePoints(linesRef.current, markersRef.current),
              0
            )
            setIsReady(true)
          } catch {
            fail()
          }
        })
      })
      .catch(fail)

    return () => {
      cancelled = true
      clearTimeout(loadWatchdog)
      resizeObserver?.disconnect()
      for (const marker of markerInstancesRef.current) marker.remove()
      markerInstancesRef.current = []
      mapRef.current?.remove()
      mapRef.current = null
      glRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!isReady) return
    mapRef.current?.getSource(SOURCE_ID)?.setData(toFeatureCollection(lines))
  }, [lines, isReady])

  // Markers are rebuilt, not moved, but never mid-drag: `markers` can change
  // while a marker is held (a snap answer lands), and removing the held marker
  // loses the drop. The drag's own update rebuilds them once it ends.
  useEffect(() => {
    const map = mapRef.current
    const gl = glRef.current
    if (!isReady || !map || !gl || isDraggingRef.current) return

    for (const marker of markerInstancesRef.current) marker.remove()
    markerInstancesRef.current = markers.map((point, index) => {
      const marker = new gl.Marker({
        element: createRouteMarkerElement(point.role),
        draggable: editable
      })
        .setLngLat([point.lng, point.lat])
        .addTo(map)
      marker.on('dragstart', () => {
        isDraggingRef.current = true
      })
      marker.on('dragend', () => {
        isDraggingRef.current = false
        const { lat, lng } = marker.getLngLat()
        onMarkerDragEndRef.current?.(index, { lat, lng })
      })
      return marker
    })
  }, [markers, editable, isReady])

  useEffect(() => {
    const map = mapRef.current
    if (!isReady || !map || !focus) return
    if (appliedFocusNonceRef.current === focus.nonce) return
    appliedFocusNonceRef.current = focus.nonce

    if (focus.type === 'center') {
      map.easeTo({
        center: [focus.point.lng, focus.point.lat],
        zoom: Math.max(map.getZoom(), FOCUS_ZOOM),
        duration: 300
      })
      return
    }
    frameRoute(
      map,
      getRouteMapFramePoints(linesRef.current, markersRef.current),
      300
    )
    // Keyed on the nonce alone: a new focus object with the same nonce is no
    // request to move.
  }, [focus?.nonce, isReady])

  return (
    <div
      role="region"
      aria-label={ariaLabel}
      className={cn('relative h-full w-full', className)}
    >
      <div ref={mapContainerRef} className="h-full w-full" />
      {!isReady ? (
        <MapLoadingOverlay />
      ) : (
        <PlannedRouteZoomControls
          onZoomIn={() => mapRef.current?.zoomIn({ duration: 250 })}
          onZoomOut={() => mapRef.current?.zoomOut({ duration: 250 })}
        />
      )}
    </div>
  )
}
