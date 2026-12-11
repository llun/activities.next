'use client'

import { FC, useEffect, useRef, useState } from 'react'

import { AppleMapsChip } from '@/lib/components/fitness/AppleMapsChip'
import { PlannedRouteZoomControls } from '@/lib/components/fitness/PlannedRouteZoomControls'
import {
  MAPKIT_LOAD_TIMEOUT_MS,
  type MapKitAnnotation,
  type MapKitCoordinateRegion,
  type MapKitMapSurface,
  type MapKitOverlay,
  type MapKitSurfaceModule,
  type MapKitTapEvent,
  boundsToRegion,
  loadMapKitSurface,
  mutedStandardMapType,
  pageToCoordinate
} from '@/lib/components/fitness/mapkitSurface'
import {
  DEFAULT_ROUTE_MAP_VIEW,
  type PlannedRouteMapLine,
  type PlannedRouteMapMarker,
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
  ROUTE_LINE_COLOR,
  ROUTE_LINE_WIDTH_PX,
  ROUTE_PENDING_COLOR,
  ROUTE_PENDING_WIDTH_PX
} from '@/lib/components/fitness/routeLineStyle'
import { useMapKitColorScheme } from '@/lib/components/fitness/useMapKitColorScheme'
import { MapLoadingOverlay } from '@/lib/components/map/MapLoadingOverlay'
import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import { cn } from '@/lib/utils'

// The same paint as the GL layers in `PlannedRouteMap`. MapKit dashes in
// pixels, so the dash is set here rather than from `ROUTE_DASH_PATTERN`.
const CASING_STYLE = {
  strokeColor: ROUTE_CASING_COLOR,
  lineWidth: ROUTE_CASING_WIDTH_PX,
  strokeOpacity: ROUTE_CASING_OPACITY
}
const STROKE_STYLES: Record<
  PlannedRouteMapLine['style'],
  Record<string, unknown>
> = {
  solid: {
    strokeColor: ROUTE_LINE_COLOR,
    lineWidth: ROUTE_LINE_WIDTH_PX,
    strokeOpacity: 1
  },
  dashed: {
    strokeColor: ROUTE_LINE_COLOR,
    lineWidth: ROUTE_LINE_WIDTH_PX,
    strokeOpacity: 1,
    lineDash: [8, 8]
  },
  pending: {
    strokeColor: ROUTE_PENDING_COLOR,
    lineWidth: ROUTE_PENDING_WIDTH_PX,
    strokeOpacity: 1
  }
}
// Drawn in this order, as the GL layers are: every casing, then every solid,
// dashed and pending stroke (MapKit stacks overlays in the order they are added).
const STROKE_ORDER: PlannedRouteMapLine['style'][] = [
  'solid',
  'dashed',
  'pending'
]

// MapKit zooms by shrinking/growing the region span.
const ZOOM_IN_FACTOR = 0.5
const ZOOM_OUT_FACTOR = 2
// About GL's zoom 14, the closest a `center` focus or a one-point route frames.
const FOCUS_SPAN_DEG = 0.02
// About GL's zoom 6 at `DEFAULT_ROUTE_MAP_VIEW`.
const DEFAULT_SPAN_DEG = 6
// A press that moves less than this is a tap, which MapKit's `single-tap` reports.
const DRAG_THRESHOLD_PX = 4

interface MarkerDrag {
  index: number
  role: PlannedRouteMapMarker['role']
  startX: number
  startY: number
  /** Shown once the pointer has moved past the threshold. */
  ghost: HTMLElement | null
}

/**
 * MapKit anchors a custom annotation by its bottom centre. A zero-sized anchor
 * with the circle translated onto its origin puts the circle's centre on the
 * coordinate whichever point MapKit anchors by (see `routeHighlightMarker`).
 * It takes no pointer events, so a press on it is a press on the map.
 */
const createAnnotationElement = (role: PlannedRouteMapMarker['role']) => {
  const anchor = document.createElement('div')
  anchor.style.position = 'relative'
  anchor.style.width = '0px'
  anchor.style.height = '0px'
  anchor.style.overflow = 'visible'
  anchor.style.pointerEvents = 'none'
  const circle = createRouteMarkerElement(role)
  circle.style.position = 'absolute'
  circle.style.left = '0px'
  circle.style.top = '0px'
  circle.style.transform = 'translate(-50%, -50%)'
  anchor.append(circle)
  return anchor
}

/**
 * The coordinate under a page point and the metres `ROUTE_MAP_TAP_TOLERANCE_PX`
 * covers there, measured by converting a second point that far to the right
 * (MapKit converts no distances itself).
 */
const probePagePoint = (
  map: MapKitMapSurface,
  pageX: number,
  pageY: number
) => {
  const coordinate = pageToCoordinate(map, pageX, pageY)
  const edge = pageToCoordinate(map, pageX + ROUTE_MAP_TAP_TOLERANCE_PX, pageY)
  if (!coordinate || !edge) return null
  const point = { lat: coordinate.latitude, lng: coordinate.longitude }
  return {
    point,
    toleranceMeters: haversineMeters(point, {
      lat: edge.latitude,
      lng: edge.longitude
    })
  }
}

const regionAround = (
  mapkit: MapKitSurfaceModule,
  point: RouteMapPoint,
  spanDeg: number
) =>
  new mapkit.CoordinateRegion(
    new mapkit.Coordinate(point.lat, point.lng),
    new mapkit.CoordinateSpan(spanDeg, spanDeg)
  )

const routeRegion = (
  mapkit: MapKitSurfaceModule,
  points: RouteMapPoint[]
): MapKitCoordinateRegion | null => {
  if (points.length === 0) return null
  const bounds = getRouteMapBounds(points)
  if (bounds.minLat === bounds.maxLat && bounds.minLng === bounds.maxLng) {
    return regionAround(mapkit, points[0], FOCUS_SPAN_DEG)
  }
  return boundsToRegion(mapkit, bounds)
}

/**
 * Apple MapKit JS sibling of `PlannedRouteMap`. MapKit has no draggable markers
 * this repo relies on, so a marker drag is read from pointer events on
 * `map.element` (as `RegionMapKit` draws its box): the press is matched to the
 * nearest marker, the map's gestures are suspended, a ghost marker follows the
 * pointer, and the release point is converted back to a coordinate.
 */
export const PlannedRouteMapKit: FC<PlannedRouteMapProps> = ({
  lines,
  markers,
  editable = false,
  focus = null,
  ariaLabel,
  onTap,
  onMarkerDragEnd,
  onUnavailable,
  className
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapContainerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<MapKitMapSurface | null>(null)
  const colorSchemeRef = useMapKitColorScheme(mapRef)
  const mapkitRef = useRef<MapKitSurfaceModule | null>(null)
  const overlaysRef = useRef<MapKitOverlay[]>([])
  const annotationsRef = useRef<MapKitAnnotation[]>([])
  const dragRef = useRef<MarkerDrag | null>(null)
  // A drag's release must not also reach the parent as a tap.
  const suppressTapRef = useRef(false)
  const [isReady, setIsReady] = useState(false)

  // Latest props for the long-lived listeners and the mount-once create effect.
  const linesRef = useRef(lines)
  const markersRef = useRef(markers)
  const editableRef = useRef(editable)
  const onTapRef = useRef(onTap)
  const onMarkerDragEndRef = useRef(onMarkerDragEnd)
  const onUnavailableRef = useRef(onUnavailable)
  // The focus present at mount is covered by the first-load framing.
  const appliedFocusNonceRef = useRef(focus?.nonce)
  useEffect(() => {
    linesRef.current = lines
    markersRef.current = markers
    editableRef.current = editable
    onTapRef.current = onTap
    onMarkerDragEndRef.current = onMarkerDragEnd
    onUnavailableRef.current = onUnavailable
  }, [lines, markers, editable, onTap, onMarkerDragEnd, onUnavailable])

  const setMapGesturesEnabled = (enabled: boolean) => {
    const map = mapRef.current
    if (!map) return
    map.isScrollEnabled = enabled
    map.isZoomEnabled = enabled
    map.isRotationEnabled = enabled
  }

  // However a drag ends (release, cancel, unmount, editing turned off), the
  // ghost goes and the map gets its gestures back.
  const endDrag = () => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    drag.ghost?.remove()
    setMapGesturesEnabled(true)
  }

  useEffect(() => {
    // SSR guard: MapKit is a browser-only CDN script.
    if (typeof window === 'undefined') return

    let cancelled = false
    let detachMapListeners: (() => void) | undefined

    // On `window`, so a pointer released outside the map still ends the drag.
    const onPointerMove = (event: PointerEvent) => {
      const drag = dragRef.current
      const container = containerRef.current
      if (!drag || !container) return
      if (
        !drag.ghost &&
        Math.hypot(event.pageX - drag.startX, event.pageY - drag.startY) <=
          DRAG_THRESHOLD_PX
      )
        return
      if (!drag.ghost) {
        const ghost = createRouteMarkerElement(drag.role)
        ghost.style.position = 'absolute'
        ghost.style.pointerEvents = 'none'
        ghost.style.transform = 'translate(-50%, -50%)'
        container.append(ghost)
        drag.ghost = ghost
      }
      const bounds = container.getBoundingClientRect()
      drag.ghost.style.left = `${event.pageX - window.scrollX - bounds.left}px`
      drag.ghost.style.top = `${event.pageY - window.scrollY - bounds.top}px`
    }
    const onPointerUp = (event: PointerEvent) => {
      const drag = dragRef.current
      const map = mapRef.current
      if (!drag) return
      if (drag.ghost && map) {
        suppressTapRef.current = true
        const coordinate = pageToCoordinate(map, event.pageX, event.pageY)
        if (coordinate) {
          onMarkerDragEndRef.current?.(drag.index, {
            lat: coordinate.latitude,
            lng: coordinate.longitude
          })
        }
      }
      endDrag()
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', endDrag)

    const loadWatchdog = setTimeout(() => {
      if (!cancelled) onUnavailableRef.current?.()
    }, MAPKIT_LOAD_TIMEOUT_MS)

    loadMapKitSurface()
      .then((mapkit) => {
        const container = mapContainerRef.current
        if (cancelled || !container) return

        try {
          const map = new mapkit.Map(container, {
            mapType: mutedStandardMapType(mapkit),
            colorScheme: colorSchemeRef.current,
            showsMapTypeControl: false,
            // The component draws its own +/−, as `ActivityRouteMapKit` does.
            showsZoomControl: false
          })
          mapkitRef.current = mapkit
          mapRef.current = map

          const onSingleTap = (event: MapKitTapEvent) => {
            if (suppressTapRef.current) {
              suppressTapRef.current = false
              return
            }
            const page = event.pointOnPage
            if (!page) return
            const probe = probePagePoint(map, page.x, page.y)
            if (!probe) return
            onTapRef.current?.({
              ...probe,
              client: { x: page.x - window.scrollX, y: page.y - window.scrollY }
            })
          }

          const onPointerDown = (event: PointerEvent) => {
            // A new press: any tap still owed to an earlier drag never came.
            suppressTapRef.current = false
            if (!editableRef.current || dragRef.current) return
            const probe = probePagePoint(map, event.pageX, event.pageY)
            if (!probe) return
            let nearest = -1
            let nearestMeters = probe.toleranceMeters
            markersRef.current.forEach((marker, index) => {
              const meters = haversineMeters(probe.point, marker)
              if (meters <= nearestMeters) {
                nearest = index
                nearestMeters = meters
              }
            })
            if (nearest < 0) return
            dragRef.current = {
              index: nearest,
              role: markersRef.current[nearest].role,
              startX: event.pageX,
              startY: event.pageY,
              ghost: null
            }
            // The press drags the marker, not the map.
            setMapGesturesEnabled(false)
          }

          map.addEventListener('single-tap', onSingleTap)
          // Capture phase: the gestures are off before MapKit's own handlers
          // inside the element see the press. No `preventDefault`, so a press
          // that never moves still ends in MapKit's `single-tap`.
          map.element.addEventListener('pointerdown', onPointerDown, true)
          detachMapListeners = () => {
            map.removeEventListener('single-tap', onSingleTap)
            map.element.removeEventListener('pointerdown', onPointerDown, true)
          }

          map.region =
            routeRegion(
              mapkit,
              getRouteMapFramePoints(linesRef.current, markersRef.current)
            ) ?? regionAround(mapkit, DEFAULT_ROUTE_MAP_VIEW, DEFAULT_SPAN_DEG)

          clearTimeout(loadWatchdog)
          setIsReady(true)
        } catch {
          clearTimeout(loadWatchdog)
          if (cancelled) return
          detachMapListeners?.()
          detachMapListeners = undefined
          mapRef.current?.destroy()
          mapRef.current = null
          mapkitRef.current = null
          onUnavailableRef.current?.()
        }
      })
      .catch(() => {
        clearTimeout(loadWatchdog)
        if (!cancelled) onUnavailableRef.current?.()
      })

    return () => {
      cancelled = true
      clearTimeout(loadWatchdog)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', endDrag)
      // Unmounting mid-drag still hands the map its gestures back first.
      endDrag()
      detachMapListeners?.()
      if (mapRef.current) mapRef.current.element.style.touchAction = ''
      overlaysRef.current = []
      annotationsRef.current = []
      mapRef.current?.destroy()
      mapRef.current = null
      mapkitRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!isReady || !map || !mapkit) return

    if (overlaysRef.current.length > 0) map.removeOverlays(overlaysRef.current)

    const drawable = lines.filter((line) => line.points.length >= 2)
    const polyline = (line: PlannedRouteMapLine, style: object) =>
      new mapkit.PolylineOverlay(
        line.points.map((point) => new mapkit.Coordinate(point.lat, point.lng)),
        { style }
      )
    const casingStyle = new mapkit.Style(CASING_STYLE)
    const overlays = [
      ...drawable
        .filter((line) => line.style !== 'pending')
        .map((line) => polyline(line, casingStyle)),
      ...STROKE_ORDER.flatMap((style) => {
        const strokeStyle = new mapkit.Style(STROKE_STYLES[style])
        return drawable
          .filter((line) => line.style === style)
          .map((line) => polyline(line, strokeStyle))
      })
    ]
    if (overlays.length > 0) map.addOverlays(overlays)
    overlaysRef.current = overlays
  }, [lines, isReady])

  // Rebuilt, not moved: by the time `markers` changes after a drag, the drag
  // has finished.
  useEffect(() => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!isReady || !map || !mapkit) return

    for (const annotation of annotationsRef.current) {
      map.removeAnnotation(annotation)
    }
    annotationsRef.current = markers.map(
      (marker) =>
        new mapkit.Annotation(
          new mapkit.Coordinate(marker.lat, marker.lng),
          () => createAnnotationElement(marker.role),
          // Drawn markers only: drags and taps are read off the map itself.
          { animates: false, enabled: false }
        )
    )
    for (const annotation of annotationsRef.current) {
      map.addAnnotation(annotation)
    }
  }, [markers, isReady])

  // `touch-action: none` while markers can be dragged: the drag is read from
  // raw pointer events, and without it the browser claims a touch drag for
  // scrolling the page and cancels the pointer (see `RegionMapKit`).
  useEffect(() => {
    const map = mapRef.current
    if (!isReady || !map) return
    map.element.style.touchAction = editable ? 'none' : ''
    if (!editable) endDrag()
    return () => {
      map.element.style.touchAction = ''
    }
  }, [editable, isReady])

  useEffect(() => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!isReady || !map || !mapkit || !focus) return
    if (appliedFocusNonceRef.current === focus.nonce) return
    appliedFocusNonceRef.current = focus.nonce

    const region =
      focus.type === 'center'
        ? regionAround(
            mapkit,
            focus.point,
            // Never zooms out, as the GL map's `zoom: max(current, 14)`.
            Math.min(map.region.span.latitudeDelta, FOCUS_SPAN_DEG)
          )
        : routeRegion(
            mapkit,
            getRouteMapFramePoints(linesRef.current, markersRef.current)
          )
    if (region) map.setRegionAnimated(region, true)
    // Keyed on the nonce alone: a new focus object with the same nonce is no
    // request to move.
  }, [focus?.nonce, isReady])

  const zoomBy = (factor: number) => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!map || !mapkit) return
    const { center, span } = map.region
    map.setRegionAnimated(
      new mapkit.CoordinateRegion(
        new mapkit.Coordinate(center.latitude, center.longitude),
        new mapkit.CoordinateSpan(
          span.latitudeDelta * factor,
          span.longitudeDelta * factor
        )
      ),
      true
    )
  }

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={ariaLabel}
      className={cn('relative h-full w-full', className)}
    >
      <div ref={mapContainerRef} className="h-full w-full" />
      {!isReady ? (
        <MapLoadingOverlay />
      ) : (
        <>
          <PlannedRouteZoomControls
            onZoomIn={() => zoomBy(ZOOM_IN_FACTOR)}
            onZoomOut={() => zoomBy(ZOOM_OUT_FACTOR)}
          />
          <AppleMapsChip className="bottom-3 right-3" />
        </>
      )}
    </div>
  )
}
