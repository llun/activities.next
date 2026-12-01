import { z } from 'zod'

import {
  decodeLeg,
  getPointsDistanceMeters,
  roundToTenth
} from '@/lib/fitness/plannedRoute/geometry'
import {
  PLANNED_ROUTE_LIMITS,
  PLANNED_ROUTE_SPORT_KEYS
} from '@/lib/fitness/plannedRoute/types'
import { NulFreeString } from '@/lib/services/fitness-files/queryParams'

const VARCHAR_MAX = 255
const DESCRIPTION_MAX = 2000
const MAX_DIRECTIONS_POINTS = 20
// An encoder writes at most six polyline characters for a precision-6
// coordinate, so a longer line is padded or is over the point limit.
const MAX_LINE_CHARS_PER_POINT = 12

// `.nullish()` LAST: an absent key must stay absent so the update leaves the
// column alone (see `optionalText` in gearRequests.ts).
const optionalText = (max: number) =>
  NulFreeString.trim()
    .max(max)
    .transform((value) => value || null)
    .nullish()

const SportSchema = z.enum(PLANNED_ROUTE_SPORT_KEYS)

// zod 4 numbers already reject Infinity and NaN.
const LatLngSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180)
})

const LegSchema = z.object({
  kind: z.enum(['snapped', 'straight', 'file']),
  line: z
    .string()
    .min(1)
    .max(PLANNED_ROUTE_LIMITS.maxLegPoints * MAX_LINE_CHARS_PER_POINT),
  elevation: z
    .array(
      z
        .number()
        .min(PLANNED_ROUTE_LIMITS.minElevationMeters)
        .max(PLANNED_ROUTE_LIMITS.maxElevationMeters)
        // Stored as the planner writes it, whatever precision a client sends.
        .transform(roundToTenth)
    )
    // zod refuses an array over its `.max()` before it looks at an element,
    // so a hostile body is not validated number by number first.
    .max(PLANNED_ROUTE_LIMITS.maxLegPoints)
    .nullable()
})

export const PlannedRouteDocumentSchema = z
  .object({
    version: z.literal(1),
    waypoints: z
      .array(LatLngSchema)
      .min(2)
      .max(PLANNED_ROUTE_LIMITS.maxWaypoints),
    legs: z.array(LegSchema).max(PLANNED_ROUTE_LIMITS.maxWaypoints - 1)
  })
  .superRefine((doc, ctx) => {
    if (doc.legs.length !== doc.waypoints.length - 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'legs must be one fewer than waypoints'
      })
      return
    }
    // Each leg is decoded against what is left of the route's point limit, so
    // a request is refused at the first leg that goes over and the legs after
    // it are never decoded.
    let remainingPoints = PLANNED_ROUTE_LIMITS.maxRoutePoints
    let distanceMeters = 0
    for (const leg of doc.legs) {
      const points = decodeLeg(leg, remainingPoints)
      if (!points) {
        ctx.addIssue({
          code: 'custom',
          message: 'a leg does not decode or the route has too many points'
        })
        return
      }
      remainingPoints -= points.length
      distanceMeters += getPointsDistanceMeters(points)
    }
    if (distanceMeters > PLANNED_ROUTE_LIMITS.maxDistanceMeters) {
      ctx.addIssue({ code: 'custom', message: 'the route is too long' })
    }
  })

const NameSchema = NulFreeString.trim().min(1).max(VARCHAR_MAX)

export const CreatePlannedRouteRequest = z.object({
  name: NameSchema,
  description: optionalText(DESCRIPTION_MAX),
  sport: SportSchema,
  route: PlannedRouteDocumentSchema
})

export const UpdatePlannedRouteRequest = z.object({
  name: NameSchema.optional(),
  description: optionalText(DESCRIPTION_MAX),
  sport: SportSchema.optional(),
  route: PlannedRouteDocumentSchema.optional()
})

export const RouteDirectionsRequest = z.object({
  sport: SportSchema,
  points: z.array(LatLngSchema).min(2).max(MAX_DIRECTIONS_POINTS)
})

// Route ids are `crypto.randomUUID()`; anything else cannot name a route.
export const PlannedRouteIdSchema = z.string().uuid()
