import { trace } from '@opentelemetry/api'
import { z } from 'zod'

import { publishActorDeletion } from '@/lib/services/actors/actorDeletion'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { logger } from '@/lib/utils/logger'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const DeleteActorRequest = z.object({
  actorId: z.string().min(1),
  delayDays: z.number().min(0).max(30).optional() // 0 = immediate, 3 = 3 days delay
})

const REFUSALS = {
  'not-found': {
    error: 'Profile not found or not owned by account',
    status: HTTP_STATUS.NOT_FOUND
  },
  // The moderators' to delete or restore (as in cancel-deletion): its owner must
  // not be able to remove what they review.
  suspended: {
    error: 'A suspended profile cannot be deleted',
    status: HTTP_STATUS.FORBIDDEN
  },
  default: {
    error: 'Cannot delete the default profile',
    status: HTTP_STATUS.BAD_REQUEST
  },
  'already-scheduled': {
    error: 'Profile is already scheduled for deletion or being deleted',
    status: HTTP_STATUS.BAD_REQUEST
  },
  last: {
    error: 'Cannot delete the last profile on the account',
    status: HTTP_STATUS.BAD_REQUEST
  }
} as const

export const POST = traceApiRoute(
  'deleteActor',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context

    logger.info({ message: 'Delete actor request started' })

    if (!currentActor.account) {
      logger.warn({ message: 'Unauthorized delete actor request - no account' })
      return apiErrorResponse(HTTP_STATUS.UNAUTHORIZED)
    }

    let body: unknown
    try {
      body = await req.json()
    } catch (err) {
      logger.error({
        message: 'Failed to parse request body',
        err: err instanceof Error ? err : new Error(String(err))
      })
      return apiResponse({
        req,
        allowedMethods: ['POST'],
        data: { error: 'Invalid JSON body' },
        responseStatusCode: HTTP_STATUS.BAD_REQUEST
      })
    }

    const parsed = DeleteActorRequest.safeParse(body)

    if (!parsed.success) {
      logger.warn({
        message: 'Invalid delete actor request body',
        errors: parsed.error.issues
      })
      return apiResponse({
        req,
        allowedMethods: ['POST'],
        data: { error: 'Invalid request body' },
        responseStatusCode: HTTP_STATUS.BAD_REQUEST
      })
    }

    const { actorId, delayDays = 0 } = parsed.data
    // Span attributes are set here, behind the guard, rather than through
    // `traceApiRoute`'s `addAttributes`: that hook runs BEFORE the handler, so
    // parsing the body there made unauthenticated callers pay for it.
    trace.getActiveSpan()?.setAttributes({ actorId, delayDays })
    logger.info({
      message: 'Processing delete actor request',
      actorId,
      delayDays,
      accountId: currentActor.account.id
    })

    // Calculate scheduled deletion time
    const scheduledAt =
      delayDays > 0
        ? new Date(Date.now() + delayDays * 24 * 60 * 60 * 1000)
        : null

    const result = await database.scheduleOwnedActorDeletion({
      accountId: currentActor.account.id,
      actorId,
      scheduledAt
    })
    if (result !== 'scheduled') {
      const { error, status } = REFUSALS[result]
      logger.warn({
        message: 'Refused delete actor request',
        actorId,
        reason: result
      })
      return apiResponse({
        req,
        allowedMethods: ['POST'],
        data: { error },
        responseStatusCode: status
      })
    }
    logger.info({
      message: 'Scheduled actor deletion',
      actorId,
      scheduledAt: scheduledAt?.toISOString() ?? 'immediate'
    })

    // An immediate deletion runs now. A delayed one is queued with a delay (or,
    // under the in-process queue, left for the periodic sweep) so it is carried
    // out when it comes due rather than staying 'scheduled' forever.
    await publishActorDeletion({ actorId, scheduledAt })
    logger.info({
      message: scheduledAt
        ? 'Handed delayed delete actor job to the queue'
        : 'Published immediate delete actor job',
      actorId
    })

    logger.info({
      message: 'Delete actor request completed successfully',
      actorId,
      scheduledAt: scheduledAt?.toISOString() ?? null,
      immediate: !scheduledAt
    })

    return apiResponse({
      req,
      allowedMethods: ['POST'],
      data: {
        actorId,
        status: 'scheduled',
        scheduledAt: scheduledAt ? scheduledAt.toISOString() : null,
        immediate: !scheduledAt
      }
    })
  })
)
