import { z } from 'zod'

import { isNamedTimeZone } from '@/lib/fitness/calendar/localDay'
import {
  DEFAULT_FITNESS_TRAINING_RANGE,
  FITNESS_TRAINING_RANGES
} from '@/lib/fitness/trainingSummary'
import { getFitnessTrainingSummary } from '@/lib/services/fitness-files/trainingSummary'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const TrainingQuery = z.object({
  range: z
    .enum(FITNESS_TRAINING_RANGES)
    .default(DEFAULT_FITNESS_TRAINING_RANGE),
  // The viewer's zone: the days and weeks are theirs, which only the browser
  // knows. Named IANA zones only, as the calendar takes them.
  time_zone: z.string().refine(isNamedTimeZone)
})

/**
 * The signed-in actor's own training load for the Training page. There is no
 * actor parameter, so nobody can read anyone else's.
 */
export const GET = traceApiRoute(
  'getFitnessTraining',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context
    const parsed = TrainingQuery.safeParse({
      range: req.nextUrl.searchParams.get('range') ?? undefined,
      time_zone: req.nextUrl.searchParams.get('time_zone') ?? ''
    })
    if (!parsed.success) {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }

    const summary = await getFitnessTrainingSummary(database, {
      actorId: currentActor.id,
      range: parsed.data.range,
      timeZone: parsed.data.time_zone
    })
    return apiResponse({
      req,
      allowedMethods: [],
      data: summary,
      responseStatusCode: 200
    })
  })
)
