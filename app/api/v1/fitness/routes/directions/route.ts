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

// Why the routing server's circuit last opened. The breaker does not keep it,
// and an open circuit answers like its cause: a rate limit stays a 429 and an
// outage a 502 for as long as the circuit is open.
let circuitCause: 'rate-limited' | 'outage' = 'outage'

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
      const retryAfter = () =>
        Math.max(
          QUEUE_RETRY_SECONDS,
          Math.ceil(valhallaProvider.breaker.remainingMs() / 1000)
        )
      const outage = (retryAfterSeconds?: number) =>
        apiResponse({
          req,
          allowedMethods: [],
          data: { error: 'The routing service did not answer' },
          responseStatusCode: HTTP_STATUS.BAD_GATEWAY,
          additionalHeaders:
            retryAfterSeconds === undefined
              ? []
              : [['Retry-After', String(retryAfterSeconds)]]
        })

      if (error instanceof LookupError) {
        // Held back by this server's own queue: never an outage.
        if (error.code === 'rate-limited') {
          return apiRateLimitedResponse(req, QUEUE_RETRY_SECONDS)
        }
        // No request went out; the failure that opened the circuit was
        // answered, and logged, when it happened.
        if (error.code === 'circuit-open') {
          return circuitCause === 'rate-limited'
            ? apiRateLimitedResponse(req, retryAfter())
            : outage(retryAfter())
        }
        // The failures that open the circuit.
        if (error.code === 'unavailable' || error.code === 'network') {
          circuitCause = error.statusCode === 429 ? 'rate-limited' : 'outage'
        }
        if (error.code === 'unavailable' && error.statusCode === 429) {
          return apiRateLimitedResponse(req, retryAfter())
        }
      }
      // getRouteDirections strips the URL and key from its errors; the
      // coordinates are never part of the log.
      logger.error({
        message: 'Route directions lookup failed',
        err: toLoggableError(error)
      })
      return outage()
    }
  })
)
