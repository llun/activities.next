import {
  PAST_FITNESS_THRESHOLDS_ERROR_MESSAGES,
  PastFitnessThresholdsRequest
} from '@/lib/services/fitness-files/thresholdHistory'
import { getTrainingZoneSettings } from '@/lib/services/fitness-files/trainingZoneSettings'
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

/**
 * Changes one of the actor's past values (its date and thresholds) and marks
 * it as set by hand. The entry in use now only changes through the zones form.
 */
export const PATCH = traceApiRoute(
  'updateFitnessThresholdHistory',
  AuthenticatedGuard<Params>(async (req, context) => {
    const { currentActor, database, params } = context
    const { id } = (await params) ?? { id: undefined }
    if (!id) return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)

    let body: unknown
    try {
      body = await req.json()
    } catch (_error) {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }
    const parsed = PastFitnessThresholdsRequest.safeParse(body)
    if (!parsed.success) {
      return apiResponse({
        req,
        allowedMethods: [],
        data: { error: parsed.error.issues[0]?.message ?? 'Invalid value' },
        responseStatusCode: 422
      })
    }

    const current = await getTrainingZoneSettings(database, currentActor.id)
    const result = await database.savePastFitnessThresholds({
      actorId: currentActor.id,
      id,
      ...parsed.data,
      current,
      now: Date.now()
    })
    if (!result.ok) {
      if (result.error === 'not_found') {
        return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
      }
      return apiResponse({
        req,
        allowedMethods: [],
        data: { error: PAST_FITNESS_THRESHOLDS_ERROR_MESSAGES[result.error] },
        responseStatusCode: 422
      })
    }
    return apiResponse({
      req,
      allowedMethods: [],
      data: { entry: result.entry },
      responseStatusCode: 200
    })
  })
)

/** Removes one of the actor's past values. */
export const DELETE = traceApiRoute(
  'deleteFitnessThresholdHistory',
  AuthenticatedGuard<Params>(async (req, context) => {
    const { currentActor, database, params } = context
    const { id } = (await params) ?? { id: undefined }
    if (!id) return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)

    const result = await database.deleteFitnessThresholds({
      actorId: currentActor.id,
      id
    })
    if (!result.ok) {
      if (result.error === 'not_found') {
        return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
      }
      return apiResponse({
        req,
        allowedMethods: [],
        data: { error: PAST_FITNESS_THRESHOLDS_ERROR_MESSAGES.in_use },
        responseStatusCode: 422
      })
    }
    return apiResponse({
      req,
      allowedMethods: [],
      data: { success: true },
      responseStatusCode: 200
    })
  })
)
