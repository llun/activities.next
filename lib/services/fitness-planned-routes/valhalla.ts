import { z } from 'zod'

import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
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
import { decodePolyline } from '@/lib/utils/polyline'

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

const round1 = (value: number) => Math.round(value * 10) / 10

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
  if (samples.length < 2 || !(intervalMeters > 0) || !usable) {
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

  const elevationAt = (distance: number) => {
    let upper = 1
    while (upper < last && positions[upper] < distance) upper += 1
    const span = positions[upper] - positions[upper - 1]
    const t = span > 0 ? (distance - positions[upper - 1]) / span : 0
    const clamped = Math.min(1, Math.max(0, t))
    return round1(
      samples[upper - 1] + (samples[upper] - samples[upper - 1]) * clamped
    )
  }

  const inserted: { distance: number; lat: number; lng: number }[] = []
  let segment = 0
  for (const position of positions) {
    if (along.some((d) => Math.abs(d - position) <= intervalMeters / 2)) {
      continue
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
  // Inserting past the per-leg cap would make the leg undecodable, so a leg
  // that would overflow keeps only its vertices.
  if (placed.length + inserted.length <= PLANNED_ROUTE_LIMITS.maxLegPoints) {
    placed.push(...inserted)
  }

  // Array.prototype.sort is stable, so a vertex stays ahead of an inserted
  // point at the same distance.
  placed.sort((a, b) => a.distance - b.distance)
  return placed.map(({ distance, lat, lng }) => ({
    lat,
    lng,
    elevation: elevationAt(distance)
  }))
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
      typeof (parsed as { error_code?: unknown }).error_code === 'number'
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
  const url = `${endpoint}/route${
    apiKey ? `?api_key=${encodeURIComponent(apiKey)}` : ''
  }`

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
    // A transport error message can echo the request URL, which carries the key.
    let message = error.message.split(url).join('[url]')
    if (apiKey) {
      for (const secret of [apiKey, encodeURIComponent(apiKey)]) {
        message = message.split(secret).join('[redacted]')
      }
    }
    throw new LookupError(error.code, message)
  }
  if (response.status === 'empty') return { status: 'no-route' }

  const unreadable = () =>
    new LookupError('parse', 'Valhalla returned an unreadable answer')
  const parsed = ValhallaAnswer.safeParse(response.json)
  if (!parsed.success || parsed.data.trip.legs.length !== points.length - 1) {
    throw unreadable()
  }

  const legs = parsed.data.trip.legs.map((leg) => {
    const decoded = decodePolyline(
      leg.shape,
      PLANNED_ROUTE_POLYLINE_PRECISION,
      PLANNED_ROUTE_LIMITS.maxLegPoints
    )
    if (!decoded || decoded.length < 2) throw unreadable()
    return encodeLeg(
      'snapped',
      mergeLegElevation(
        decoded,
        leg.elevation ?? [],
        leg.elevation_interval ?? ELEVATION_INTERVAL_METERS
      )
    )
  })
  return { status: 'ok', legs }
}
