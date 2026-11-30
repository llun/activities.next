import type { PlannedRouteMapMarker } from '@/lib/components/fitness/plannedRouteMapTypes'
import {
  ROUTE_LINE_COLOR,
  ROUTE_MARKER_END_COLOR,
  ROUTE_MARKER_START_COLOR
} from '@/lib/components/fitness/routeLineStyle'

const MARKER_STYLE: Record<
  PlannedRouteMapMarker['role'],
  { size: number; fill: string; border: string }
> = {
  start: { size: 18, fill: ROUTE_MARKER_START_COLOR, border: '#ffffff' },
  via: { size: 16, fill: '#ffffff', border: ROUTE_LINE_COLOR },
  end: { size: 18, fill: ROUTE_MARKER_END_COLOR, border: '#ffffff' }
}

/**
 * The waypoint circle both planned route maps draw (a GL `Marker` element, a
 * MapKit `Annotation` element and the drag ghost). Built from inline styles
 * only, so the GL stylesheet and Tailwind's layers cannot restyle it.
 */
export const createRouteMarkerElement = (
  role: PlannedRouteMapMarker['role']
): HTMLElement => {
  const { size, fill, border } = MARKER_STYLE[role]
  const element = document.createElement('div')
  element.setAttribute('aria-hidden', 'true')
  element.style.boxSizing = 'border-box'
  element.style.width = `${size}px`
  element.style.height = `${size}px`
  element.style.borderRadius = '50%'
  element.style.border = `3px solid ${border}`
  element.style.backgroundColor = fill
  element.style.boxShadow = '0 1px 3px rgba(0, 0, 0, 0.35)'
  return element
}
