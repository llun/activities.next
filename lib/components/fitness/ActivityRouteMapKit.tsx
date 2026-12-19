'use client'

import { Minus, Plus } from 'lucide-react'
import { FC, useEffect, useMemo, useRef, useState } from 'react'

import type {
  FitnessRouteSample,
  FitnessRouteSegment
} from '@/lib/client/fitnessRoutes'
import { AppleMapsChip } from '@/lib/components/fitness/AppleMapsChip'
import {
  ROUTE_PRIVACY_HINT_TAP_TIMEOUT_MS,
  ROUTE_PRIVACY_HINT_TOLERANCE_PX,
  RoutePrivacyHint,
  type RoutePrivacyHintPoint,
  type RoutePrivacyHintSize,
  isHoverCapablePointer
} from '@/lib/components/fitness/RoutePrivacyHint'
import {
  type ActivityPhotoPinView,
  createActivityPhotoPinElement
} from '@/lib/components/fitness/activityPhotoPin'
import {
  findRouteSampleForElapsed,
  getDistanceToHiddenSegments,
  getRouteSamplesInRange,
  getScaledCoordinateDistance
} from '@/lib/components/fitness/mapGeometry'
import {
  MAPKIT_LOAD_TIMEOUT_MS,
  type MapKitAnnotation,
  type MapKitMapSurface,
  type MapKitOverlay,
  type MapKitSurfaceModule,
  type MapKitTapEvent,
  boundsToRegion,
  loadMapKitSurface,
  mutedStandardMapType,
  pageToCoordinate
} from '@/lib/components/fitness/mapkitSurface'
import { createRouteHighlightElement } from '@/lib/components/fitness/routeHighlightMarker'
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
import { useMapKitColorScheme } from '@/lib/components/fitness/useMapKitColorScheme'
import { MapLoadingOverlay } from '@/lib/components/map/MapLoadingOverlay'

// Mirrors the GL activity route paint (both read `routeLineStyle`): orange for
// the shared trace over a white casing, green for the segments hidden from other
// viewers by a privacy location.
const CASING_ROUTE_STYLE = {
  strokeColor: ROUTE_CASING_COLOR,
  lineWidth: ROUTE_CASING_WIDTH_PX,
  strokeOpacity: ROUTE_CASING_OPACITY
}
const VISIBLE_ROUTE_STYLE = {
  strokeColor: ROUTE_LINE_COLOR,
  lineWidth: ROUTE_LINE_WIDTH_PX,
  strokeOpacity: 1
}
const SELECTION_ROUTE_STYLE = {
  strokeColor: ROUTE_SELECTION_COLOR,
  lineWidth: ROUTE_SELECTION_WIDTH_PX,
  strokeOpacity: ROUTE_SELECTION_OPACITY,
  lineCap: 'round',
  lineJoin: 'round'
}
const HIDDEN_ROUTE_STYLE = {
  strokeColor: ROUTE_HIDDEN_COLOR,
  lineWidth: ROUTE_HIDDEN_WIDTH_PX,
  strokeOpacity: ROUTE_HIDDEN_OPACITY
}
// MapKit zooms by shrinking/growing the region span; these mirror the GL buttons.
const ZOOM_IN_FACTOR = 0.5
const ZOOM_OUT_FACTOR = 2

const getRouteBounds = (samples: FitnessRouteSample[]) => {
  const initial = samples[0]
  let minLng = initial.lng
  let maxLng = initial.lng
  let minLat = initial.lat
  let maxLat = initial.lat

  for (let index = 1; index < samples.length; index += 1) {
    minLng = Math.min(minLng, samples[index].lng)
    maxLng = Math.max(maxLng, samples[index].lng)
    minLat = Math.min(minLat, samples[index].lat)
    maxLat = Math.max(maxLat, samples[index].lat)
  }

  return { minLat, maxLat, minLng, maxLng }
}

/**
 * Value signature of the drawable route. Callers hand us freshly-built arrays on
 * every render, so effects key on this string instead of array identity — that is
 * what keeps a chart hover from rebuilding the overlays (or the map itself).
 */
const getRouteSignature = (segments: FitnessRouteSegment[]) =>
  segments
    .map((segment) => {
      const first = segment.samples[0]
      const last = segment.samples[segment.samples.length - 1]
      return [
        segment.isHiddenByPrivacy ? 'hidden' : 'visible',
        segment.samples.length,
        first.lat,
        first.lng,
        last.lat,
        last.lng
      ].join(',')
    })
    .join('|')

/**
 * Wire the privacy hint to a MapKit map.
 *
 * MapKit exposes no pointer events on overlays and no hover event at all, so
 * "is the pointer on a green line?" is answered geometrically: convert the page
 * point to a coordinate, measure it against the hidden segments, and compare
 * against a tolerance obtained by converting a second point one tolerance-width
 * away. Deriving the tolerance through the same projection is what keeps it a
 * true pixel distance at any zoom, without reading the region span or the
 * element's box.
 *
 * Deliberately does NOT touch `isScrollEnabled` / `touchAction` the way
 * RegionMapKit's draw mode does — this is a passive readout and must leave
 * panning and pinch-zoom completely alone.
 */
const attachPrivacyHintListeners = (
  map: MapKitMapSurface,
  segmentsRef: { current: FitnessRouteSegment[] },
  setPoint: (point: RoutePrivacyHintPoint | null) => void,
  setContainerSize: (size: RoutePrivacyHintSize | null) => void,
  timeoutRef: { current: ReturnType<typeof setTimeout> | undefined }
) => {
  const resolvePoint = (pageX: number, pageY: number) => {
    // Read through the ref, never a captured array: the create effect runs once
    // and would otherwise hit-test the first render's geometry forever.
    const segments = segmentsRef.current
    if (!segments.some((segment) => segment.isHiddenByPrivacy)) return null

    const coordinate = pageToCoordinate(map, pageX, pageY)
    const toleranceProbe = pageToCoordinate(
      map,
      pageX + ROUTE_PRIVACY_HINT_TOLERANCE_PX,
      pageY
    )
    if (!coordinate || !toleranceProbe) return null

    const target = { lat: coordinate.latitude, lng: coordinate.longitude }
    const tolerance = getScaledCoordinateDistance(target, {
      lat: toleranceProbe.latitude,
      lng: toleranceProbe.longitude
    })
    const distance = getDistanceToHiddenSegments(segments, target)
    if (distance === null || distance > tolerance) return null

    const bounds = map.element.getBoundingClientRect()
    setContainerSize({ width: bounds.width, height: bounds.height })
    return {
      x: pageX - bounds.left - window.scrollX,
      y: pageY - bounds.top - window.scrollY
    }
  }

  const clearHint = () => {
    clearTimeout(timeoutRef.current)
    timeoutRef.current = undefined
    setPoint(null)
  }

  const onPointerMove = (event: PointerEvent | MouseEvent) => {
    clearTimeout(timeoutRef.current)
    timeoutRef.current = undefined
    setPoint(resolvePoint(event.pageX, event.pageY))
  }

  // Touch has no pointer-leave, so a tap-opened hint retires on a timer.
  // MapKit's own `single-tap` is used rather than a synthetic pointerdown/up
  // pair because MapKit already tells a tap apart from the end of a pan. It
  // also fires for a mouse press, so on a device that can hover the timer is
  // left unarmed and `pointerleave` governs instead.
  const onSingleTap = (event: MapKitTapEvent) => {
    const pointOnPage = event.pointOnPage
    if (!pointOnPage) return

    const point = resolvePoint(pointOnPage.x, pointOnPage.y)
    setPoint(point)
    clearTimeout(timeoutRef.current)
    timeoutRef.current = undefined
    if (!point || isHoverCapablePointer()) return
    timeoutRef.current = setTimeout(() => {
      setPoint(null)
    }, ROUTE_PRIVACY_HINT_TAP_TIMEOUT_MS)
  }

  map.element.addEventListener('pointermove', onPointerMove)
  map.element.addEventListener('pointerleave', clearHint)
  map.element.addEventListener('pointercancel', clearHint)
  map.addEventListener('single-tap', onSingleTap)

  return () => {
    map.element.removeEventListener('pointermove', onPointerMove)
    map.element.removeEventListener('pointerleave', clearHint)
    map.element.removeEventListener('pointercancel', clearHint)
    map.removeEventListener('single-tap', onSingleTap)
  }
}

export interface ActivityRouteMapKitProps {
  /** Drawable route segments (each with at least two samples). */
  routeSegments: FitnessRouteSegment[]
  /** Flat, time-ordered samples used to resolve the highlighted position. */
  routeSamples: FitnessRouteSample[]
  /** Elapsed offset hovered on the analysis charts, or null when not hovering. */
  highlightedElapsedSeconds?: number | null
  /** A picked lap or climb, drawn as a band under that stretch of route. */
  highlightedRange?: { startSeconds: number; endSeconds: number } | null
  /** Called when MapKit can't load/render so the caller can fall back. */
  onUnavailable: () => void
  /** Called once the route is drawn and framed, so a cover can fade out. */
  onDrawn?: () => void
  /** The post's photos the viewer may see, drawn as thumbnail pins. */
  photoPins?: ActivityPhotoPinView[]
  /** Opens a pinned photo in the post's media viewer. */
  onOpenPhoto?: (attachmentId: string) => void
}

const NO_PHOTO_PINS: ActivityPhotoPinView[] = []

/**
 * Apple MapKit JS sibling of the GL `ActivityMapPanel` map: the activity route as
 * `PolylineOverlay`s plus a custom dot annotation that follows the chart hover.
 * Zoom controls drive `setRegionAnimated` because MapKit has no
 * `zoomIn`/`zoomOut`.
 */
export const ActivityRouteMapKit: FC<ActivityRouteMapKitProps> = ({
  routeSegments,
  routeSamples,
  highlightedElapsedSeconds = null,
  highlightedRange = null,
  onUnavailable,
  onDrawn,
  photoPins = NO_PHOTO_PINS,
  onOpenPhoto
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<MapKitMapSurface | null>(null)
  const colorSchemeRef = useMapKitColorScheme(mapRef)
  const mapkitRef = useRef<MapKitSurfaceModule | null>(null)
  const markerRef = useRef<MapKitAnnotation | null>(null)
  const overlaysRef = useRef<MapKitOverlay[]>([])
  const selectionOverlaysRef = useRef<MapKitOverlay[]>([])
  const onUnavailableRef = useRef(onUnavailable)
  const onDrawnRef = useRef(onDrawn)
  const [isMapLoaded, setIsMapLoaded] = useState(false)
  const [privacyHintPoint, setPrivacyHintPoint] =
    useState<RoutePrivacyHintPoint | null>(null)
  const privacyHintTimeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [privacyHintContainerSize, setPrivacyHintContainerSize] =
    useState<RoutePrivacyHintSize | null>(null)

  useEffect(() => {
    onUnavailableRef.current = onUnavailable
  }, [onUnavailable])
  useEffect(() => {
    onDrawnRef.current = onDrawn
  }, [onDrawn])
  const onOpenPhotoRef = useRef(onOpenPhoto)
  useEffect(() => {
    onOpenPhotoRef.current = onOpenPhoto
  }, [onOpenPhoto])

  const drawableRouteSegments = useMemo(
    () => routeSegments.filter((segment) => segment.samples.length >= 2),
    [routeSegments]
  )
  const routeSamplesForBounds = useMemo(
    () => drawableRouteSegments.flatMap((segment) => segment.samples),
    [drawableRouteSegments]
  )
  const routeSignature = useMemo(
    () => getRouteSignature(drawableRouteSegments),
    [drawableRouteSegments]
  )
  const hasDrawableRoute = routeSamplesForBounds.length > 0

  const segmentsRef = useRef(drawableRouteSegments)
  const boundsSamplesRef = useRef(routeSamplesForBounds)
  useEffect(() => {
    segmentsRef.current = drawableRouteSegments
    boundsSamplesRef.current = routeSamplesForBounds
  }, [drawableRouteSegments, routeSamplesForBounds])

  const activeSample = useMemo(() => {
    if (typeof highlightedElapsedSeconds !== 'number') return null
    return findRouteSampleForElapsed(routeSamples, highlightedElapsedSeconds)
  }, [highlightedElapsedSeconds, routeSamples])

  // Create the map once. The route arrays are read from refs (never from the
  // dependency array) so a chart hover — which hands this component brand-new
  // array identities on every parent render — can't tear the map down and
  // rebuild it. Route data changes are handled by the overlay effect below.
  useEffect(() => {
    // SSR guard: MapKit is a browser-only CDN script.
    if (typeof window === 'undefined') return
    if (!hasDrawableRoute) return

    const container = containerRef.current
    if (!container) return

    let cancelled = false
    setIsMapLoaded(false)

    const loadWatchdog = setTimeout(() => {
      if (!cancelled) onUnavailableRef.current()
    }, MAPKIT_LOAD_TIMEOUT_MS)

    // Assigned once the map exists — the cleanup below runs whether or not the
    // load ever resolved, so it cannot reach the map directly. Mirrors
    // RegionMapKit, the repo's other `map.element` pointer consumer.
    let detachPrivacyHintListeners: (() => void) | undefined

    loadMapKitSurface()
      .then((mapkit) => {
        if (cancelled) return

        try {
          const map = new mapkit.Map(container, {
            mapType: mutedStandardMapType(mapkit),
            colorScheme: colorSchemeRef.current,
            showsMapTypeControl: false,
            // The component draws its own +/− (see `zoomBy`). MapKit's native
            // zoom control would be a second pair, partly under the "Apple
            // Maps" chip, so it is turned off.
            showsZoomControl: false
          })
          mapkitRef.current = mapkit
          mapRef.current = map

          detachPrivacyHintListeners = attachPrivacyHintListeners(
            map,
            segmentsRef,
            setPrivacyHintPoint,
            setPrivacyHintContainerSize,
            privacyHintTimeoutRef
          )

          clearTimeout(loadWatchdog)
          setIsMapLoaded(true)
        } catch {
          clearTimeout(loadWatchdog)
          if (cancelled) return
          mapRef.current?.destroy()
          mapRef.current = null
          onUnavailableRef.current()
        }
      })
      .catch(() => {
        clearTimeout(loadWatchdog)
        if (!cancelled) onUnavailableRef.current()
      })

    return () => {
      cancelled = true
      clearTimeout(loadWatchdog)
      detachPrivacyHintListeners?.()
      clearTimeout(privacyHintTimeoutRef.current)
      privacyHintTimeoutRef.current = undefined
      setPrivacyHintPoint(null)
      markerRef.current = null
      overlaysRef.current = []
      selectionOverlaysRef.current = []
      mapRef.current?.destroy()
      mapRef.current = null
      mapkitRef.current = null
      setIsMapLoaded(false)
    }
  }, [hasDrawableRoute])

  // (Re)draw the route overlays and re-frame the region whenever the route data
  // actually changes — keyed on the geometry's value signature, not its identity.
  useEffect(() => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!isMapLoaded || !map || !mapkit) return

    if (overlaysRef.current.length > 0) {
      map.removeOverlays(overlaysRef.current)
      overlaysRef.current = []
    }

    const boundsSamples = boundsSamplesRef.current
    if (boundsSamples.length === 0) return

    const casingStyle = new mapkit.Style(CASING_ROUTE_STYLE)
    const visibleStyle = new mapkit.Style(VISIBLE_ROUTE_STYLE)
    const hiddenStyle = new mapkit.Style(HIDDEN_ROUTE_STYLE)
    const toCoordinates = (segment: FitnessRouteSegment) =>
      segment.samples.map(
        (sample) => new mapkit.Coordinate(sample.lat, sample.lng)
      )
    // MapKit draws overlays in the order they are added, so every casing goes in
    // ahead of every line: the white halo sits under the whole trace.
    const overlays = [
      ...segmentsRef.current.map(
        (segment) =>
          new mapkit.PolylineOverlay(toCoordinates(segment), {
            style: casingStyle
          })
      ),
      ...segmentsRef.current.map(
        (segment) =>
          new mapkit.PolylineOverlay(toCoordinates(segment), {
            style: segment.isHiddenByPrivacy ? hiddenStyle : visibleStyle
          })
      )
    ]
    if (overlays.length > 0) {
      map.addOverlays(overlays)
      overlaysRef.current = overlays
    }

    map.region = boundsToRegion(mapkit, getRouteBounds(boundsSamples))
    onDrawnRef.current?.()
    // The polylines under the hint were just replaced, so an open hint would be
    // pointing at geometry that no longer exists.
    clearTimeout(privacyHintTimeoutRef.current)
    privacyHintTimeoutRef.current = undefined
    setPrivacyHintPoint(null)
  }, [isMapLoaded, routeSignature])

  // Draw the picked lap or climb as a band under the route. MapKit stacks
  // overlays in the order they are added, so the route overlays are lifted
  // back on top after the band goes in.
  const selectionStart = highlightedRange?.startSeconds
  const selectionEnd = highlightedRange?.endSeconds
  useEffect(() => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!isMapLoaded || !map || !mapkit) return

    if (selectionOverlaysRef.current.length > 0) {
      map.removeOverlays(selectionOverlaysRef.current)
      selectionOverlaysRef.current = []
    }
    if (typeof selectionStart !== 'number' || typeof selectionEnd !== 'number')
      return

    const style = new mapkit.Style(SELECTION_ROUTE_STYLE)
    const overlays = getRouteSamplesInRange(segmentsRef.current, {
      startSeconds: selectionStart,
      endSeconds: selectionEnd
    }).map(
      (samples) =>
        new mapkit.PolylineOverlay(
          samples.map(
            (sample) => new mapkit.Coordinate(sample.lat, sample.lng)
          ),
          { style }
        )
    )
    if (overlays.length === 0) return
    map.addOverlays(overlays)
    selectionOverlaysRef.current = overlays
    if (overlaysRef.current.length > 0) {
      map.removeOverlays(overlaysRef.current)
      map.addOverlays(overlaysRef.current)
    }
  }, [isMapLoaded, routeSignature, selectionStart, selectionEnd])

  // Move (or clear) the highlighted-position marker as the chart hover changes.
  useEffect(() => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!isMapLoaded || !map || !mapkit) return

    if (markerRef.current) {
      map.removeAnnotation(markerRef.current)
      markerRef.current = null
    }
    if (!activeSample) return

    // A custom annotation, not a `MarkerAnnotation`: Apple's teardrop pin is
    // anchored by its tip, so it renders above the sample it marks instead of on
    // it. The shared dot element matches the GL circle layers exactly.
    const isHiddenByPrivacy = Boolean(activeSample.isHiddenByPrivacy)
    const marker = new mapkit.Annotation(
      new mapkit.Coordinate(activeSample.lat, activeSample.lng),
      () => createRouteHighlightElement(isHiddenByPrivacy),
      // The dot is a chart-hover follower: it should neither animate in on every
      // move nor become selectable.
      { animates: false, enabled: false }
    )
    map.addAnnotation(marker)
    markerRef.current = marker
  }, [activeSample, isMapLoaded])

  // The photo pins, redrawn when the pins change. Drawn after the route, so
  // they sit above it.
  useEffect(() => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!isMapLoaded || !map || !mapkit || photoPins.length === 0) return

    const annotations = photoPins.map(
      (pin) =>
        new mapkit.Annotation(
          new mapkit.Coordinate(pin.latitude, pin.longitude),
          () =>
            createActivityPhotoPinElement(pin, () =>
              onOpenPhotoRef.current?.(pin.attachmentId)
            ),
          { animates: false }
        )
    )
    for (const annotation of annotations) map.addAnnotation(annotation)
    return () => {
      // A destroyed map (the component going away) takes its annotations
      // with it.
      if (mapRef.current !== map) return
      for (const annotation of annotations) map.removeAnnotation(annotation)
    }
  }, [isMapLoaded, photoPins])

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
    <>
      <div
        ref={containerRef}
        role="img"
        aria-label="Activity route map"
        className="h-full w-full"
      />
      {!isMapLoaded ? (
        <MapLoadingOverlay />
      ) : (
        <>
          <div className="absolute left-3 top-3 flex flex-col overflow-hidden rounded-sm border border-input bg-background/95">
            <button
              type="button"
              onClick={() => zoomBy(ZOOM_IN_FACTOR)}
              className="flex size-8 items-center justify-center text-foreground hover:bg-muted"
              aria-label="Zoom in map"
            >
              <Plus className="size-4" />
            </button>
            <div className="h-px bg-border" />
            <button
              type="button"
              onClick={() => zoomBy(ZOOM_OUT_FACTOR)}
              className="flex size-8 items-center justify-center text-foreground hover:bg-muted shadow-[inset_0_-2px_0_var(--control-edge)]"
              aria-label="Zoom out map"
            >
              <Minus className="size-4" />
            </button>
          </div>
          <AppleMapsChip className="bottom-3 right-3" />
          {/* The screen-reader equivalent is rendered once by the parent panel,
              which wraps both renderers — not here, or it would be duplicated
              on the Apple branch. */}
          <RoutePrivacyHint
            point={privacyHintPoint}
            containerSize={privacyHintContainerSize}
          />
        </>
      )}
    </>
  )
}
