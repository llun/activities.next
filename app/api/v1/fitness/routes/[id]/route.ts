import { toPlannedRouteEntity } from '@/lib/services/fitness-planned-routes/entities'
import {
  PlannedRouteIdSchema,
  UpdatePlannedRouteRequest
} from '@/lib/services/fitness-planned-routes/requests'
import { computePlannedRouteTotals } from '@/lib/services/fitness-planned-routes/totals'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

interface Params {
  id: string
}

export const PATCH = traceApiRoute(
  'updateFitnessPlannedRoute',
  AuthenticatedGuard<Params>(
    async (req, { currentActor, database, params }) => {
      const id = PlannedRouteIdSchema.safeParse((await params)?.id)
      if (!id.success) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)

      // Another actor's route answers the same 404 as a missing one, before
      // the body is looked at.
      const existing = await database.getFitnessPlannedRoute({
        id: id.data,
        actorId: currentActor.id
      })
      if (!existing) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)

      let body: unknown
      try {
        body = await req.json()
      } catch (_error) {
        return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
      }

      const parsed = UpdatePlannedRouteRequest.safeParse(body)
      if (!parsed.success) {
        return apiErrorResponse(HTTP_STATUS.UNPROCESSABLE_ENTITY)
      }

      const route = await database.updateFitnessPlannedRoute({
        id: id.data,
        actorId: currentActor.id,
        ...parsed.data,
        ...(parsed.data.route
          ? computePlannedRouteTotals(parsed.data.route)
          : {})
      })
      if (!route) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)

      return apiResponse({
        req,
        allowedMethods: [],
        data: { route: toPlannedRouteEntity(route) },
        responseStatusCode: HTTP_STATUS.OK
      })
    }
  )
)

export const DELETE = traceApiRoute(
  'deleteFitnessPlannedRoute',
  AuthenticatedGuard<Params>(
    async (req, { currentActor, database, params }) => {
      const id = PlannedRouteIdSchema.safeParse((await params)?.id)
      if (!id.success) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)

      const deleted = await database.deleteFitnessPlannedRoute({
        id: id.data,
        actorId: currentActor.id
      })
      if (!deleted) return apiErrorResponse(HTTP_STATUS.NOT_FOUND)

      return apiResponse({
        req,
        allowedMethods: [],
        data: { success: true },
        responseStatusCode: HTTP_STATUS.OK
      })
    }
  )
)
