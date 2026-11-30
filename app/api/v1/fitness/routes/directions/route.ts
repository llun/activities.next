import { getConfig } from '@/lib/config'
import { RouteDirectionsRequest } from '@/lib/services/fitness-planned-routes/requests'
import {
  getRouteDirections,
  valhallaProvider
} from '@/lib/services/fitness-planned-routes/valhalla'
import { LookupError } from '@/lib/services/gallery/lookups/lookupRequest'
import { createWindowCounter } from '@/lib/services/gallery/lookups/rateLimit'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { logger } from '@/lib/utils/logger'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiRateLimitedResponse,
  apiResponse
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

// Per process, like the lookup limiters: a planner drag sends one call per
// changed leg, so 2 a second is generous for a person and a cap for a script.
const directionsPerActor = createWindowCounter({
  limit: 120,
  windowMs: 60_000
})

// How long to wait when this server's own queue for the routing server is
// full. An open circuit knows its own, longer, wait.
const QUEUE_RETRY_SECONDS = 5

export const POST = traceApiRoute(
  'getFitnessRouteDirections',
  AuthenticatedGuard(async (req, { currentActor }) => {
    const hit = directionsPerActor.consume(currentActor.id)
    if (!hit.allowed) {
      return apiRateLimitedResponse(req, hit.retryAfterSeconds)
    }

    let body: unknown
    try {
      body = await req.json()
    } catch (_error) {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }

    const parsed = RouteDirectionsRequest.safeParse(body)
    if (!parsed.success) {
      return apiErrorResponse(HTTP_STATUS.UNPROCESSABLE_ENTITY)
    }

    const config = getConfig()
    const { endpoint, apiKey } = config.fitnessRouting
    if (!endpoint) {
      return apiResponse({
        req,
        allowedMethods: [],
        data: { error: 'Route snapping is not set up on this server' },
        responseStatusCode: HTTP_STATUS.SERVICE_UNAVAILABLE
      })
    }

    try {
      const result = await getRouteDirections({
        sport: parsed.data.sport,
        points: parsed.data.points,
        endpoint,
        apiKey,
        host: config.host
      })
      if (result.status === 'no-route') {
        return apiResponse({
          req,
          allowedMethods: [],
          data: { error: 'No route found between these points' },
          // Not 422: that is this route's answer to a body it cannot read,
          // which the planner must not take for "no road here".
          responseStatusCode: HTTP_STATUS.NOT_FOUND
        })
      }
      return apiResponse({
        req,
        allowedMethods: [],
        data: { legs: result.legs },
        responseStatusCode: HTTP_STATUS.OK
      })
    } catch (error) {
      // Held back, not broken: this server's queue is full, the routing
      // server answered 429, or its circuit is still open after either.
      if (
        error instanceof LookupError &&
        (error.code === 'rate-limited' ||
          error.code === 'circuit-open' ||
          (error.code === 'unavailable' && error.statusCode === 429))
      ) {
        return apiRateLimitedResponse(
          req,
          Math.max(
            QUEUE_RETRY_SECONDS,
            Math.ceil(valhallaProvider.breaker.remainingMs() / 1000)
          )
        )
      }
      // getRouteDirections strips the URL and key from its errors; the
      // coordinates are never part of the log.
      logger.error({
        message: 'Route directions lookup failed',
        err: toLoggableError(error)
      })
      return apiResponse({
        req,
        allowedMethods: [],
        data: { error: 'The routing service did not answer' },
        responseStatusCode: HTTP_STATUS.BAD_GATEWAY
      })
    }
  })
)
