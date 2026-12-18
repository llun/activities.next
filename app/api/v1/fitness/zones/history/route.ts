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

/**
 * The signed-in actor's own dated zones (Zones → History), oldest first. The
 * last entry is the one in use now. There is no actor parameter, so nobody can
 * read anyone else's.
 */
export const GET = traceApiRoute(
  'getFitnessThresholdHistory',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context
    const entries = await database.getFitnessThresholdHistoryEntries({
      actorId: currentActor.id
    })
    return apiResponse({
      req,
      allowedMethods: [],
      data: { entries },
      responseStatusCode: 200
    })
  })
)

/** Adds a past value, set by hand. */
export const POST = traceApiRoute(
  'addFitnessThresholdHistory',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context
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
