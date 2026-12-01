import { PLANNED_ROUTE_LIMITS } from '@/lib/fitness/plannedRoute/types'
import { toPlannedRouteEntity } from '@/lib/services/fitness-planned-routes/entities'
import { CreatePlannedRouteRequest } from '@/lib/services/fitness-planned-routes/requests'
import { computePlannedRouteTotals } from '@/lib/services/fitness-planned-routes/totals'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const POST = traceApiRoute(
  'createFitnessPlannedRoute',
  AuthenticatedGuard(async (req, { currentActor, database }) => {
    let body: unknown
    try {
      body = await req.json()
    } catch (_error) {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }

    const parsed = CreatePlannedRouteRequest.safeParse(body)
    if (!parsed.success) {
      return apiErrorResponse(HTTP_STATUS.UNPROCESSABLE_ENTITY)
    }

    // The limit is checked and the route inserted under one lock per actor.
    const route = await database.createFitnessPlannedRouteWithinLimit({
      actorId: currentActor.id,
      name: parsed.data.name,
      description: parsed.data.description,
      sport: parsed.data.sport,
      route: parsed.data.route,
      ...computePlannedRouteTotals(parsed.data.route),
      maxRoutes: PLANNED_ROUTE_LIMITS.maxRoutesPerActor
    })
    if (!route) {
      return apiResponse({
        req,
        allowedMethods: [],
        data: { error: 'Route limit reached' },
        responseStatusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY
      })
    }

    return apiResponse({
      req,
      allowedMethods: [],
      data: { route: toPlannedRouteEntity(route) },
      responseStatusCode: HTTP_STATUS.OK
    })
  })
)
