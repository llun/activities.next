import { z } from 'zod'

import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import {
  encodeLeg,
  getPointsDistanceMeters,
  roundToTenth
} from '@/lib/fitness/plannedRoute/geometry'
import {
  PLANNED_ROUTE_LIMITS,
  PLANNED_ROUTE_POLYLINE_PRECISION,
  PlannedRouteLeg,
  PlannedRoutePoint,
  PlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'
import {
  LookupError,
  LookupFetch,
  LookupProvider,
  lookupPost
} from '@/lib/services/gallery/lookups/lookupRequest'
import {
  createCircuitBreaker,
  createLimiter
} from '@/lib/services/gallery/lookups/rateLimit'
import { countPolylinePoints, decodePolyline } from '@/lib/utils/polyline'

const ELEVATION_INTERVAL_METERS = 30

export const createValhallaProvider = (): LookupProvider => ({
  name: 'Valhalla',
  limiter: createLimiter({
    maxConcurrent: 2,
    minIntervalMs: 250,
    maxWaitMs: 8_000,
    maxQueue: 50
  }),
  breaker: createCircuitBreaker({ defaultOpenMs: 30_000, maxOpenMs: 300_000 }),
  timeoutMs: 8_000,
  connectTimeoutMs: 3_000,
  maxBodyBytes: 2 * 1024 * 1024
})

export const valhallaProvider = createValhallaProvider()

const BICYCLE_TYPES = {
  ride: 'road',
  gravel_ride: 'cross',
  mountain_bike_ride: 'mountain',
  ebike_ride: 'hybrid'
} as const

export const getValhallaCosting = (sport: PlannedRouteSport) => {
  switch (sport) {
    case 'ride':
    case 'gravel_ride':
    case 'mountain_bike_ride':
    case 'ebike_ride':
      return {
        costing: 'bicycle',
        costing_options: {
          bicycle: { bicycle_type: BICYCLE_TYPES[sport] }
        }
      }
    case 'trail_run':
    case 'hike':
      return {
        costing: 'pedestrian',
        costing_options: { pedestrian: { max_hiking_difficulty: 3 } }
      }
    case 'run':
    case 'walk':
      return { costing: 'pedestrian' }
  }
}

/**
 * Valhalla returns one elevation sample every `intervalMeters` along a leg,
 * starting at 0, plus a last one at the leg's end. This gives every vertex an
 * elevation interpolated by distance along the line, and adds a point at each
 * sample position that is more than half an interval from every vertex, so a
 * long straight segment keeps its hills.
 */
export const mergeLegElevation = (
  points: { lat: number; lng: number }[],
  samples: number[],
  intervalMeters: number
): PlannedRoutePoint[] => {
  // Routers answer -32768 where they have no elevation data; one bad sample
  // drops the leg's elevation so the route can still be saved.
  const usable = samples.every(
    (sample) =>
      Number.isFinite(sample) &&
      sample >= PLANNED_ROUTE_LIMITS.minElevationMeters &&
      sample <= PLANNED_ROUTE_LIMITS.maxElevationMeters
  )
  // An interval under a metre is not an answer to the request this client
  // sends, and would place every sample at the start of the leg.
  if (samples.length < 2 || !(intervalMeters >= 1) || !usable) {
    return points.map(({ lat, lng }) => ({ lat, lng, elevation: null }))
  }

  const along = [0]
  for (let i = 1; i < points.length; i += 1) {
    along.push(along[i - 1] + haversineMeters(points[i - 1], points[i]))
  }
  const length = along[along.length - 1]
  const last = samples.length - 1
  const positions = samples.map((_, i) =>
    i === last ? length : Math.min(i * intervalMeters, length)
  )

  // `positions` and `along` both rise, so each list is walked once, however
  // many samples the routing server sends.
  const half = intervalMeters / 2
  // Inserting past the per-leg limit would make the leg undecodable, so a leg
  // that would overflow keeps only its vertices, and stops collecting points
  // as soon as that is known.
  const room = PLANNED_ROUTE_LIMITS.maxLegPoints - points.length
  let overflows = false
  const inserted: { distance: number; lat: number; lng: number }[] = []
  let near = 0
  let segment = 0
  for (const position of positions) {
    while (near < along.length && along[near] < position - half) near += 1
    if (near < along.length && along[near] <= position + half) continue
    if (inserted.length >= room) {
      overflows = true
      break
    }
    while (segment < along.length - 2 && along[segment + 1] < position) {
      segment += 1
    }
    const span = along[segment + 1] - along[segment]
    const t = span > 0 ? (position - along[segment]) / span : 0
    const from = points[segment]
    const to = points[segment + 1]
    inserted.push({
      distance: position,
      lat: from.lat + (to.lat - from.lat) * t,
      lng: from.lng + (to.lng - from.lng) * t
    })
  }

  const placed = points.map((point, i) => ({
    distance: along[i],
    lat: point.lat,
    lng: point.lng
  }))
  if (!overflows) placed.push(...inserted)

  // Array.prototype.sort is stable, so a vertex stays ahead of an inserted
  // point at the same distance.
  placed.sort((a, b) => a.distance - b.distance)
  let upper = 1
  return placed.map(({ distance, lat, lng }) => {
    while (upper < last && positions[upper] < distance) upper += 1
    const span = positions[upper] - positions[upper - 1]
    const t = span > 0 ? (distance - positions[upper - 1]) / span : 0
    const clamped = Math.min(1, Math.max(0, t))
    return {
      lat,
      lng,
      elevation: roundToTenth(
        samples[upper - 1] + (samples[upper] - samples[upper - 1]) * clamped
      )
    }
  })
}

export type RouteDirectionsResult =
  { status: 'ok'; legs: PlannedRouteLeg[] } | { status: 'no-route' }

const ValhallaAnswer = z.object({
  trip: z.object({
    legs: z.array(
      z.object({
        shape: z.string(),
        elevation: z.array(z.number()).optional(),
        elevation_interval: z.number().optional()
      })
    )
  })
})

// Valhalla answers every request it rejects with a 400 and an error code.
// Only these say the request was sound and no route came of it: the path is
// longer than the server allows (154), the points lie in unconnected regions
// (170), no road is near a point (171), or nothing joins them (441, 442). Any
// other code is a request this client or that server got wrong, and must not
// read as "no road here".
const NO_ROUTE_ERROR_CODES = new Set<unknown>([154, 170, 171, 441, 442])

const isNoRouteAnswer = ({
  statusCode,
  body
}: {
  statusCode: number
  body: string
}) => {
  if (statusCode !== 400) return false
  try {
    const parsed: unknown = JSON.parse(body)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      NO_ROUTE_ERROR_CODES.has((parsed as { error_code?: unknown }).error_code)
    )
  } catch {
    return false
  }
}

export const getRouteDirections = async ({
  sport,
  points,
  endpoint,
  apiKey,
  host,
  fetch,
  provider = valhallaProvider
}: {
  sport: PlannedRouteSport
  points: { lat: number; lng: number }[]
  endpoint: string
  apiKey?: string | null
  host: string
  fetch?: LookupFetch
  provider?: LookupProvider
}): Promise<RouteDirectionsResult> => {
  // The configured endpoint is the route action itself, with no query string.
  // Built with URL so the string is already in the form the request is sent
  // in, which is the form an error message would echo.
  const target = new URL(endpoint)
  if (apiKey) target.searchParams.set('api_key', apiKey)
  const url = target.toString()

  let response
  try {
    response = await lookupPost({
      provider,
      url,
      body: {
        locations: points.map(({ lat, lng }) => ({ lat, lon: lng })),
        ...getValhallaCosting(sport),
        directions_type: 'none',
        elevation_interval: ELEVATION_INTERVAL_METERS,
        units: 'kilometers'
      },
      headers: { 'X-Client-Id': host },
      fetch,
      isEmptyAnswer: isNoRouteAnswer
    })
  } catch (error) {
    if (!(error instanceof LookupError)) throw error
    // A transport error message can echo the request URL, which carries the
    // key, or the endpoint on its own. The key is also removed by pattern: a
    // redirect or another encoder can spell it differently from every form
    // listed below.
    let message = error.message
      .split(url)
      .join('[url]')
      .split(endpoint)
      .join('[url]')
      .replace(/([?&]api_key=)[^&\s'"]+/gi, '$1[redacted]')
    if (apiKey) {
      for (const secret of [apiKey, encodeURIComponent(apiKey)]) {
        message = message.split(secret).join('[redacted]')
      }
    }
    throw new LookupError(error.code, message, error.statusCode)
  }
  if (response.status === 'empty') return { status: 'no-route' }

  const unreadable = () =>
    new LookupError('parse', 'Valhalla returned an unreadable answer')
  const parsed = ValhallaAnswer.safeParse(response.json)
  if (!parsed.success || parsed.data.trip.legs.length !== points.length - 1) {
    throw unreadable()
  }

  // shortcut: an answer the planner could not hold reads as "no route": a
  // stretch with more points than a leg may have, or legs that together have
  // more points or distance than a whole route. The planner then asks leg by
  // leg, and for a single long stretch asks the user for a point in between.
  // Thin the line instead if stretches this long turn out to be common.
  const tooLarge: RouteDirectionsResult = { status: 'no-route' }
  const legs: PlannedRouteLeg[] = []
  let pointCount = 0
  let distanceMeters = 0
  for (const leg of parsed.data.trip.legs) {
    // Counted before decoding, so an over-long line costs one pass over its
    // characters and allocates nothing.
    if (countPolylinePoints(leg.shape) > PLANNED_ROUTE_LIMITS.maxLegPoints) {
      return tooLarge
    }
    const decoded = decodePolyline(
      leg.shape,
      PLANNED_ROUTE_POLYLINE_PRECISION,
      PLANNED_ROUTE_LIMITS.maxLegPoints
    )
    if (!decoded || decoded.length < 2) throw unreadable()
    distanceMeters += getPointsDistanceMeters(decoded)
    if (distanceMeters > PLANNED_ROUTE_LIMITS.maxDistanceMeters) return tooLarge

    const points = mergeLegElevation(
      decoded,
      leg.elevation ?? [],
      leg.elevation_interval ?? ELEVATION_INTERVAL_METERS
    )
    pointCount += points.length
    if (pointCount > PLANNED_ROUTE_LIMITS.maxRoutePoints) return tooLarge
    legs.push(encodeLeg('snapped', points))
  }
  return { status: 'ok', legs }
}
