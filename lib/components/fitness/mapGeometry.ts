import type {
  FitnessRouteHeatmapBounds,
  FitnessRouteHeatmapSegment
} from '@/lib/client'
import type {
  FitnessRouteSample,
  FitnessRouteSegment
} from '@/lib/client/fitnessRoutes'
import type { LatLng } from '@/lib/fitness/regions'

// Absolute grid-cell size (degrees) used to cluster route points for the initial
// view. ~5° ≈ a few hundred km, so activities within a metro area land in the
// same or an 8-connected neighbouring cell while far-apart regions (e.g. Europe
// vs Singapore) fall into disjoint, non-adjacent cells. See computeFocusBounds.
const FOCUS_CLUSTER_CELL_DEG = 5

export const buildRouteGeoJson = (segments: FitnessRouteHeatmapSegment[]) => ({
  type: 'FeatureCollection' as const,
  features: segments
    .filter((segment) => segment.points.length >= 2)
    .map((segment) => ({
      type: 'Feature' as const,
      properties: {
        isHiddenByPrivacy: Boolean(segment.isHiddenByPrivacy)
      },
      geometry: {
        type: 'LineString' as const,
        coordinates: segment.points.map((point) => [point.lng, point.lat])
      }
    }))
})

// Thin route geometry toward `maxPoints` vertices so the GL line layer stays
// performant on large caches (a whole-world cache can aggregate far more). The
// stride is derived from the global vertex total, so it bounds the dominant cost
// — long routes — proportionally; each segment still keeps its first and last
// vertex, so routes span their full extent. This is a best-effort target, not a
// hard ceiling: the per-segment endpoint floor (~2 vertices per segment) keeps a
// realistic many-route cache well under budget, but pathological inputs (tens of
// thousands of tiny segments) could still exceed it.
export const downsampleSegments = (
  segments: FitnessRouteHeatmapSegment[],
  maxPoints: number
): FitnessRouteHeatmapSegment[] => {
  const totalPoints = segments.reduce(
    (sum, segment) => sum + segment.points.length,
    0
  )
  if (totalPoints <= maxPoints) {
    return segments
  }

  const stride = Math.ceil(totalPoints / maxPoints)
  return segments.map((segment) => {
    if (segment.points.length <= 2) {
      return segment
    }

    const points = segment.points.filter((_, index) => index % stride === 0)
    const lastPoint = segment.points[segment.points.length - 1]
    if (points[points.length - 1] !== lastPoint) {
      points.push(lastPoint)
    }
    return { ...segment, points }
  })
}

export interface RouteFocusBounds {
  bounds: FitnessRouteHeatmapBounds
  /** True when the view was tightened to a single dense cluster (disjoint data). */
  focused: boolean
}

const cellKey = (cellX: number, cellY: number) => `${cellX}:${cellY}`

// A grid cell's point count plus the bounding box of the (finite) vertices in it,
// accumulated in a single pass so the focused extent needs no second scan.
interface FocusCell {
  count: number
  minLat: number
  maxLat: number
  minLng: number
  maxLng: number
}

// Pick the initial map view for a route cache. A whole-world / multi-region cache
// has bounds spanning every recorded region (e.g. Europe *and* Singapore), so
// fitting the full extent renders the routes as a tiny scatter on a flat world
// map. Instead, bucket the route vertices into an absolute lon/lat grid, flood
// fill the 8-connected cluster containing the densest cell, and fit to that
// cluster — so the map opens zoomed in on where most activity is while the user
// can still pan to the other regions. For a single contiguous region every
// vertex falls in one connected cluster, so the authoritative full bounds are
// returned unchanged (focused: false).
//
// Note: clusters straddling the antimeridian (±180° lon) land in non-adjacent
// cells and would not be merged; that is acceptable for this best-effort initial
// framing (mercator fitBounds has its own antimeridian limitations regardless).
export const computeFocusBounds = (
  segments: FitnessRouteHeatmapSegment[],
  bounds: FitnessRouteHeatmapBounds
): RouteFocusBounds => {
  // Single pass: bucket every finite vertex into an absolute grid cell, tracking
  // each cell's point count and bounding box. Non-finite vertices are skipped so
  // they never create a spurious cell.
  const cells = new Map<string, FocusCell>()
  for (const segment of segments) {
    for (const point of segment.points) {
      if (!Number.isFinite(point.lng) || !Number.isFinite(point.lat)) continue
      const key = cellKey(
        Math.floor(point.lng / FOCUS_CLUSTER_CELL_DEG),
        Math.floor(point.lat / FOCUS_CLUSTER_CELL_DEG)
      )
      const cell = cells.get(key)
      if (!cell) {
        cells.set(key, {
          count: 1,
          minLat: point.lat,
          maxLat: point.lat,
          minLng: point.lng,
          maxLng: point.lng
        })
        continue
      }
      cell.count += 1
      if (point.lat < cell.minLat) cell.minLat = point.lat
      if (point.lat > cell.maxLat) cell.maxLat = point.lat
      if (point.lng < cell.minLng) cell.minLng = point.lng
      if (point.lng > cell.maxLng) cell.maxLng = point.lng
    }
  }

  // 0 or 1 occupied cell: nothing to disambiguate — show the full bounds.
  if (cells.size <= 1) {
    return { bounds, focused: false }
  }

  let seedKey = ''
  let seedCount = -1
  for (const [key, cell] of cells) {
    if (cell.count > seedCount) {
      seedCount = cell.count
      seedKey = key
    }
  }

  // 8-connected flood fill over occupied cells starting from the densest one.
  // Cells are marked visited as they are enqueued, so each is pushed exactly
  // once and only occupied neighbours enter the stack.
  const cluster = new Set<string>([seedKey])
  const stack = [seedKey]
  while (stack.length > 0) {
    const key = stack.pop() as string
    const [cellX, cellY] = key.split(':').map(Number)
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        if (dx === 0 && dy === 0) continue
        const neighborKey = cellKey(cellX + dx, cellY + dy)
        if (cells.has(neighborKey) && !cluster.has(neighborKey)) {
          cluster.add(neighborKey)
          stack.push(neighborKey)
        }
      }
    }
  }

  // Every occupied cell is in one connected cluster → the data is contiguous, so
  // the full bounds already frame it well.
  if (cluster.size === cells.size) {
    return { bounds, focused: false }
  }

  // Union the densest cluster's per-cell boxes into the focused extent. Each cell
  // came from at least one finite vertex, so the result is always finite.
  let minLat = Infinity
  let maxLat = -Infinity
  let minLng = Infinity
  let maxLng = -Infinity
  for (const key of cluster) {
    const cell = cells.get(key) as FocusCell
    if (cell.minLat < minLat) minLat = cell.minLat
    if (cell.maxLat > maxLat) maxLat = cell.maxLat
    if (cell.minLng < minLng) minLng = cell.minLng
    if (cell.maxLng > maxLng) maxLng = cell.maxLng
  }

  return { bounds: { minLat, maxLat, minLng, maxLng }, focused: true }
}

/**
 * The parts of each route segment that fall inside a time range, as separate
 * runs of at least two samples: the stretch to highlight for a picked lap or
 * climb. A segment the range only grazes with one sample contributes nothing.
 */
export const getRouteSamplesInRange = (
  segments: FitnessRouteSegment[],
  range: { startSeconds: number; endSeconds: number }
): FitnessRouteSample[][] =>
  segments.flatMap((segment) => {
    const runs: FitnessRouteSample[][] = []
    let run: FitnessRouteSample[] = []
    for (const sample of segment.samples) {
      if (
        sample.elapsedSeconds >= range.startSeconds &&
        sample.elapsedSeconds <= range.endSeconds
      ) {
        run.push(sample)
      } else if (run.length > 0) {
        runs.push(run)
        run = []
      }
    }
    if (run.length > 0) runs.push(run)
    return runs.filter((entry) => entry.length >= 2)
  })

// Binary-search the route sample nearest to an elapsed offset (the samples are
// ordered by elapsedSeconds). Drives the "follow the chart hover on the map"
// highlight in both the GL and MapKit activity route maps.
export const findRouteSampleForElapsed = (
  samples: FitnessRouteSample[],
  elapsedSeconds: number
): FitnessRouteSample | null => {
  if (samples.length === 0) return null
  if (!Number.isFinite(elapsedSeconds)) return null

  let low = 0
  let high = samples.length - 1

  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (samples[mid].elapsedSeconds < elapsedSeconds) {
      low = mid + 1
    } else {
      high = mid
    }
  }

  if (low <= 0) return samples[0]

  const candidate = samples[low]
  const previousCandidate = samples[low - 1]

  return Math.abs(previousCandidate.elapsedSeconds - elapsedSeconds) <
    Math.abs(candidate.elapsedSeconds - elapsedSeconds)
    ? previousCandidate
    : candidate
}

/**
 * Planar distance between two coordinates, in "scaled degrees": latitude
 * degrees, with longitude narrowed by cos(latitude) so the measure is isotropic
 * on screen. A naive `hypot(dLat, dLng)` treats a degree of longitude as a
 * degree of latitude, which away from the equator makes an east-west tolerance
 * feel far looser than a north-south one — at 55°N a longitude degree is barely
 * half as wide. The unit is arbitrary and only ever compared against another
 * distance produced by this same function, so no metres conversion is needed.
 *
 * Equirectangular rather than haversine on purpose: this measures a pointer
 * against a route inside one map viewport, where the flat-earth error is far
 * below a pixel, and the caller derives its tolerance through the same
 * projection.
 */
export const getScaledCoordinateDistance = (a: LatLng, b: LatLng): number => {
  const longitudeScale = Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180))
  return Math.hypot(a.lat - b.lat, (a.lng - b.lng) * longitudeScale)
}

// Distance from `point` to the segment running from `start` to `end`, measured
// with `getScaledCoordinateDistance`. Standard point-to-line-segment projection,
// clamped to the segment's ends so a pointer past a segment's tip measures to
// the tip rather than to the infinite line.
const getDistanceToSegment = (
  point: LatLng,
  start: LatLng,
  end: LatLng
): number => {
  const deltaLat = end.lat - start.lat
  const deltaLng = end.lng - start.lng

  if (deltaLat === 0 && deltaLng === 0) {
    return getScaledCoordinateDistance(point, start)
  }

  const projection =
    ((point.lat - start.lat) * deltaLat + (point.lng - start.lng) * deltaLng) /
    (deltaLat * deltaLat + deltaLng * deltaLng)
  const clamped = Math.min(1, Math.max(0, projection))

  return getScaledCoordinateDistance(point, {
    lat: start.lat + clamped * deltaLat,
    lng: start.lng + clamped * deltaLng
  })
}

/**
 * Distance from `point` to the nearest privacy-hidden stretch of the route, or
 * `null` when the route has none. Backs the Apple MapKit hover hint, which —
 * unlike the GL renderers, whose layers hit-test themselves — has no pointer
 * events on its overlays and must decide "is the pointer on a green line?"
 * geometrically. Callers compare the result against a tolerance obtained from
 * the same projection, so the shared unit stays internal to this module.
 */
export const getDistanceToHiddenSegments = (
  segments: { isHiddenByPrivacy?: boolean; samples: LatLng[] }[],
  point: LatLng
): number | null => {
  let nearest: number | null = null

  for (const segment of segments) {
    if (!segment.isHiddenByPrivacy) continue

    for (let index = 1; index < segment.samples.length; index += 1) {
      const distance = getDistanceToSegment(
        point,
        segment.samples[index - 1],
        segment.samples[index]
      )
      if (nearest === null || distance < nearest) nearest = distance
    }

    // A hidden stretch reduced to a single sample still has a position worth
    // measuring; without this it would be silently unhoverable.
    if (segment.samples.length === 1) {
      const distance = getScaledCoordinateDistance(point, segment.samples[0])
      if (nearest === null || distance < nearest) nearest = distance
    }
  }

  return nearest
}

export type Box = { nw: LatLng; se: LatLng }

export const round2 = (value: number): number => Number(value.toFixed(2))

// Normalize any two points to nw (top-left) / se (bottom-right), rounded to the
// same 2-dp precision the coordinate fields and serialization use.
export const boxFromPoints = (a: LatLng, b: LatLng): Box => ({
  nw: {
    lat: round2(Math.max(a.lat, b.lat)),
    lng: round2(Math.min(a.lng, b.lng))
  },
  se: {
    lat: round2(Math.min(a.lat, b.lat)),
    lng: round2(Math.max(a.lng, b.lng))
  }
})

export const boxToPolygon = (box: Box) => ({
  type: 'Feature' as const,
  properties: {},
  geometry: {
    type: 'Polygon' as const,
    coordinates: [
      [
        [box.nw.lng, box.nw.lat],
        [box.se.lng, box.nw.lat],
        [box.se.lng, box.se.lat],
        [box.nw.lng, box.se.lat],
        [box.nw.lng, box.nw.lat]
      ]
    ]
  }
})

const EARTH_RADIUS_METERS = 6_371_008.8
const CIRCLE_POLYGON_STEPS = 64

/**
 * A GeoJSON polygon approximating the circle of `radiusMeters` around `center`.
 *
 * GL engines have no circle-with-a-radius-in-metres primitive — a `circle` layer
 * is sized in pixels — so the privacy-zone picker draws each hide radius as a
 * fill + outline of this ring instead, which stays the right size at every zoom
 * (Apple MapKit gets that for free from `CircleOverlay`). Each vertex is the
 * great-circle destination from the centre along an evenly spaced bearing, so
 * the ring is a true circle on the ground rather than an ellipse at high
 * latitudes. The ring is closed (first vertex repeated), as GeoJSON requires.
 */
export const circleToPolygon = (
  center: LatLng,
  radiusMeters: number,
  steps: number = CIRCLE_POLYGON_STEPS
) => {
  const latitude = (center.lat * Math.PI) / 180
  const longitude = (center.lng * Math.PI) / 180
  const angularDistance = radiusMeters / EARTH_RADIUS_METERS

  const ring: [number, number][] = []
  for (let step = 0; step < steps; step += 1) {
    const bearing = (step / steps) * 2 * Math.PI
    const vertexLatitude = Math.asin(
      Math.sin(latitude) * Math.cos(angularDistance) +
        Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(bearing)
    )
    const vertexLongitude =
      longitude +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude),
        Math.cos(angularDistance) -
          Math.sin(latitude) * Math.sin(vertexLatitude)
      )
    ring.push([
      (vertexLongitude * 180) / Math.PI,
      (vertexLatitude * 180) / Math.PI
    ])
  }
  ring.push(ring[0])

  return {
    type: 'Polygon' as const,
    coordinates: [ring]
  }
}
