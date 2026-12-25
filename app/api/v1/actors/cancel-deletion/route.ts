import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import { hasSameOriginProof } from '@/lib/services/guards/sameOriginProof'
import { resolveSessionAccount } from '@/lib/services/guards/sessionActor'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const ALLOWED_METHODS = [HttpMethod.enum.POST]

const CancelDeletionRequest = z.object({
  actorId: z.string().min(1)
})

export const POST = traceApiRoute(
  'cancelActorDeletion',
  async (req: NextRequest) => {
    const database = getDatabase()
    if (!database) {
      return apiErrorResponse(HTTP_STATUS.UNAUTHORIZED)
    }

    // Account-level resolution: a disabled account must still be able to cancel
    // a scheduled deletion, so the disabled check is opted out of. An
    // unconfirmed account is still refused.
    const resolved = await resolveSessionAccount(database, {
      allowDisabled: true
    })
    if (resolved.type === 'unauthenticated') {
      return apiErrorResponse(HTTP_STATUS.UNAUTHORIZED)
    }
    if (resolved.type === 'blocked') {
      return apiErrorResponse(HTTP_STATUS.FORBIDDEN)
    }
    const { account } = resolved

    // This route authenticates the cookie session manually instead of using
    // AuthenticatedGuard, so it must apply the same CSRF same-origin proof.
    if (!hasSameOriginProof(req)) {
      return apiErrorResponse(HTTP_STATUS.FORBIDDEN)
    }

    const body = await req.json().catch(() => null)
    const parsed = CancelDeletionRequest.safeParse(body)

    if (!parsed.success) {
      return apiResponse({
        req,
        allowedMethods: ALLOWED_METHODS,
        data: { error: 'Invalid request body' },
        responseStatusCode: HTTP_STATUS.BAD_REQUEST
      })
    }

    const { actorId } = parsed.data

    // Get all actors for this account
    const actors = await database.getActorsForAccount({
      accountId: account.id
    })

    // Find the actor
    const actor = actors.find((a) => a.id === actorId)
    if (!actor) {
      return apiResponse({
        req,
        allowedMethods: ALLOWED_METHODS,
        data: { error: 'Profile not found or not owned by account' },
        responseStatusCode: HTTP_STATUS.NOT_FOUND
      })
    }

    // A suspended actor's scheduled deletion may be the administrator's hard
    // delete (DELETE /api/v1/admin/accounts/:id requires suspension, marks the
    // actor `scheduled`, then enqueues the job). Letting the owner clear it
    // would race the queue and defeat the moderation decision, so a suspended
    // target is refused. Only the TARGET actor is checked: another actor on the
    // account being suspended must not block cancelling this one.
    if (actor.suspendedAt) {
      return apiResponse({
        req,
        allowedMethods: ALLOWED_METHODS,
        data: { error: 'Forbidden' },
        responseStatusCode: HTTP_STATUS.FORBIDDEN
      })
    }

    // Check if actor is scheduled for deletion (can only cancel if scheduled, not if already deleting)
    const deletionStatus = await database.getActorDeletionStatus({
      id: actorId
    })
    if (!deletionStatus?.status) {
      return apiResponse({
        req,
        allowedMethods: ALLOWED_METHODS,
        data: { error: 'Profile is not scheduled for deletion' },
        responseStatusCode: HTTP_STATUS.BAD_REQUEST
      })
    }

    // Cancel the deletion, unless it started in the meantime
    if (
      deletionStatus.status === 'deleting' ||
      !(await database.cancelActorDeletion({ actorId }))
    ) {
      return apiResponse({
        req,
        allowedMethods: ALLOWED_METHODS,
        data: { error: 'Cannot cancel deletion that is already in progress' },
        responseStatusCode: HTTP_STATUS.BAD_REQUEST
      })
    }

    return apiResponse({
      req,
      allowedMethods: ALLOWED_METHODS,
      data: {
        actorId,
        status: 'cancelled'
      }
    })
  }
)
