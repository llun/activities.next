/**
 * The contract both planned route maps (GL in `PlannedRouteMap`, Apple MapKit in
 * `PlannedRouteMapKit`) share, so the planner, the saved-route page and the
 * public shared page drive either engine the same way.
 */

export interface RouteMapPoint {
  lat: number
  lng: number
}

/**
 * One drawn stretch. `solid` is the route line over its white casing, `dashed`
 * the same colours dashed (a stretch that could not be snapped), `pending` a
 * thin grey line with no casing while the stretch is being fetched.
 */
export interface PlannedRouteMapLine {
  key: string
  points: RouteMapPoint[]
  style: 'solid' | 'dashed' | 'pending'
}

export interface PlannedRouteMapMarker {
  lat: number
  lng: number
  role: 'start' | 'via' | 'end'
}

/** A change of `nonce` fits the view to the route, or centres on a point. */
export type PlannedRouteMapFocus =
  | { type: 'fit'; nonce: number }
  | { type: 'center'; point: RouteMapPoint; nonce: number }

/**
 * A tap anywhere on the map. The maps do no hit-testing: the parent decides
 * whether the tap hit a marker, the line or empty map, using `toleranceMeters`
 * (what `ROUTE_MAP_TAP_TOLERANCE_PX` covers at that spot) and `client` (the
 * pointer's viewport position, for anchoring a menu).
 */
export interface PlannedRouteMapTap {
  point: RouteMapPoint
  toleranceMeters: number
  client: { x: number; y: number }
}

export interface PlannedRouteMapProps {
  lines: PlannedRouteMapLine[]
  markers: PlannedRouteMapMarker[]
  /** Markers can be dragged; `onMarkerDragEnd` fires on release. */
  editable?: boolean
  focus?: PlannedRouteMapFocus | null
  ariaLabel: string
  onTap?: (tap: PlannedRouteMapTap) => void
  onMarkerDragEnd?: (index: number, point: RouteMapPoint) => void
  /** The map could not load or render. */
  onUnavailable?: () => void
  className?: string
}

export const ROUTE_MAP_TAP_TOLERANCE_PX = 16

/** Where a map with no route opens. */
export const DEFAULT_ROUTE_MAP_VIEW = { lat: 52.1, lng: 5.3, zoom: 6 }

/** Every point the view frames: all line points and all markers. */
export const getRouteMapFramePoints = (
  lines: PlannedRouteMapLine[],
  markers: PlannedRouteMapMarker[]
): RouteMapPoint[] => [
  ...lines.flatMap((line) => line.points),
  ...markers.map(({ lat, lng }) => ({ lat, lng }))
]

export const getRouteMapBounds = (points: RouteMapPoint[]) => ({
  minLat: Math.min(...points.map((point) => point.lat)),
  maxLat: Math.max(...points.map((point) => point.lat)),
  minLng: Math.min(...points.map((point) => point.lng)),
  maxLng: Math.max(...points.map((point) => point.lng))
})
