import {
  HEAT_COUNT_COLOR_STOPS,
  HEAT_VISIBLE_BASE_OPACITY,
  heatColorForCount,
  heatOpacityForCount
} from '@/lib/services/fitness-files/heatmapTiles/constants'
import {
  FitnessRouteHeatmapBounds,
  FitnessRouteHeatmapSegment
} from '@/lib/types/database/fitnessRouteHeatmap'
import { projectWebMercator } from '@/lib/utils/webMercator'

// A static thumbnail does not need every vertex, so the geometry is downsampled
// hard before encoding. This keeps the SVG fallback small.
const STATIC_IMAGE_POINT_BUDGET = 2000
// The still image draws the design's orange-to-yellow heat, which is the
// interactive ramp (`HEAT_COUNT_COLOR_STOPS`) from its orange stop onward: its
// red stop, a road ridden once, is the colour the share image no longer uses.
// So a road ridden once is that ramp's orange and a busy one blends towards its
// yellow, with the same stop counts the interactive map blends over. Dropping
// the first `[count, colour]` pair rather than listing orange and yellow again
// keeps one source for the colours themselves.
const STATIC_HEAT_COLOR_STOPS = HEAT_COUNT_COLOR_STOPS.slice(2)
// Geometry without a visit count (the untiled blob: one polyline per activity)
// draws in the ramp's first colour, as a count of one does.
const FLAT_ROUTE_COLOR = heatColorForCount(1, STATIC_HEAT_COLOR_STOPS)
const SVG_PADDING = 12

export interface StaticHeatmapImageInput {
  segments: FitnessRouteHeatmapSegment[]
  bounds: FitnessRouteHeatmapBounds | null
  width: number
  height: number
}

// Drop non-finite vertices (corrupt GPS / parse artifacts) before encoding or
// projecting — a single NaN/Infinity would corrupt the polyline or the SVG
// bounding box. Segments left with fewer than 2 points are discarded.
const usableSegments = (segments: FitnessRouteHeatmapSegment[]) =>
  segments
    .map((segment) => ({
      ...segment,
      points: segment.points.filter(
        (point) => Number.isFinite(point.lat) && Number.isFinite(point.lng)
      )
    }))
    .filter((segment) => segment.points.length >= 2)

// Thin geometry toward `maxPoints` total vertices using a global stride, keeping
// each segment's first and last vertex so routes retain their full extent. A
// local copy of the route-map downsampler so this server module does not import
// the `'use client'` map component.
const downsampleToBudget = (
  segments: FitnessRouteHeatmapSegment[],
  maxPoints: number
): FitnessRouteHeatmapSegment[] => {
  const totalPoints = segments.reduce(
    (sum, segment) => sum + segment.points.length,
    0
  )
  if (totalPoints <= maxPoints) return segments

  const stride = Math.ceil(totalPoints / maxPoints)
  return segments.map((segment) => {
    if (segment.points.length <= 2) return segment

    const points = segment.points.filter((_, index) => index % stride === 0)
    const lastPoint = segment.points[segment.points.length - 1]
    if (points[points.length - 1] !== lastPoint) {
      points.push(lastPoint)
    }
    return { ...segment, points }
  })
}

const round1 = (value: number) => Math.round(value * 10) / 10
const round2 = (value: number) => Math.round(value * 100) / 100

/** The flat opacity an untiled polyline has always been drawn at. */
const STATIC_ROUTE_STROKE_OPACITY = 0.85

const emptyHeatmapSvg = (width: number, height: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Route heatmap">` +
  `<rect width="100%" height="100%" fill="#f8f9fa"/>` +
  `</svg>`

/**
 * Renders the route lines as a standalone SVG on a plain background — the
 * keyless fallback used when Apple Maps is not configured. Points are projected
 * with Web Mercator and scaled to fit the viewport, so the route shapes match
 * what the interactive map shows (minus the basemap).
 */
export const buildHeatmapSvg = ({
  segments,
  bounds,
  width,
  height
}: StaticHeatmapImageInput): string => {
  const downsampled = downsampleToBudget(
    usableSegments(segments),
    STATIC_IMAGE_POINT_BUDGET * 3
  )
  if (!bounds || downsampled.length === 0) {
    return emptyHeatmapSvg(width, height)
  }

  // Project to an absolute Mercator plane (north maps to smaller y, so no flip),
  // then fit the projected bounding box into the padded viewport.
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  const projected = downsampled.map((segment) => ({
    // Carried through so the stroke can shade by it. A segment from the untiled
    // blob has no count — it is one activity's polyline, not a shared stretch
    // of road — and falls back to the flat opacity the image always used.
    count: (segment as { count?: number }).count,
    points: segment.points.map((point) => {
      const { x, y } = projectWebMercator(point, 0)
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      return { x, y }
    })
  }))

  const spanX = Math.max(maxX - minX, 1e-9)
  const spanY = Math.max(maxY - minY, 1e-9)
  const innerWidth = Math.max(width - 2 * SVG_PADDING, 1)
  const innerHeight = Math.max(height - 2 * SVG_PADDING, 1)
  const scale = Math.min(innerWidth / spanX, innerHeight / spanY)
  const offsetX = SVG_PADDING + (innerWidth - spanX * scale) / 2
  const offsetY = SVG_PADDING + (innerHeight - spanY * scale) / 2

  const polylines = projected
    .map(({ count, points }) => {
      const coords = points
        .map(
          ({ x, y }) =>
            `${round1((x - minX) * scale + offsetX)},${round1((y - minY) * scale + offsetY)}`
        )
        .join(' ')
      // Shaded by visit count when the geometry came from the pyramid, using
      // the same `heatOpacityForCount` the interactive map's ramp is generated
      // from — so a thumbnail and the map it links to read alike. Untiled
      // geometry keeps the flat opacity: inventing a count for it would be a
      // lie about how often a road was ridden.
      const opacity =
        typeof count === 'number'
          ? round2(heatOpacityForCount(count, HEAT_VISIBLE_BASE_OPACITY))
          : STATIC_ROUTE_STROKE_OPACITY
      // The colour follows the count along the same ramp as the opacity, so a
      // busier road reads hotter as well as stronger.
      const color =
        typeof count === 'number'
          ? heatColorForCount(count, STATIC_HEAT_COLOR_STOPS)
          : FLAT_ROUTE_COLOR
      return `<polyline points="${coords}" fill="none" stroke="${color}" stroke-width="1.4" stroke-opacity="${opacity}" stroke-linecap="round" stroke-linejoin="round"/>`
    })
    .join('')

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Route heatmap">` +
    `<rect width="100%" height="100%" fill="#f8f9fa"/>` +
    polylines +
    `</svg>`
  )
}
