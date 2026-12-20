import { z } from 'zod'

import { updateStatusInteractionPolicyFromUserInput } from '@/lib/actions/updateStatusInteractionPolicy'
import { movedAccountResponse } from '@/lib/services/accounts/movedAccount'
import { OAuthGuardAnyScope } from '@/lib/services/guards/OAuthGuard'
import { getMastodonStatus } from '@/lib/services/mastodon/getMastodonStatus'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { parseStatusRequestBody } from '@/lib/services/statuses/parseStatusRequestBody'
import { Scope } from '@/lib/types/database/operations'
import { QuoteApprovalPolicy } from '@/lib/types/domain/status'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_403,
  ERROR_422,
  ERROR_500,
  apiCorsError,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.PUT]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

const BodySchema = z.object({
  quote_approval_policy: QuoteApprovalPolicy,
  operation_id: z.string().optional(),
  operationId: z.string().optional()
})

// PUT /api/v1/statuses/:id/interaction_policy — the author sets who may quote
// this status. Rewrites the content-blob policy without recording an edit (so
// edited_at never flips) and re-federates the note so its advertised
// interactionPolicy.canQuote refreshes.
export const PUT = traceApiRoute(
  'updateStatusInteractionPolicy',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.write, Scope.enum['write:statuses']],
    async (req, context) => {
      const { database, currentActor, params } = context
      const encodedStatusId = (await params).id
      if (!encodedStatusId) return apiCorsError(req, CORS_HEADERS, 404)
      const moved = movedAccountResponse(req, CORS_HEADERS, currentActor)
      if (moved) return moved
      const statusId = await resolveStatusIdParam(database, encodedStatusId)

      let parsed: z.infer<typeof BodySchema>
      try {
        const result = BodySchema.safeParse(await parseStatusRequestBody(req))
        if (!result.success) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_422,
            responseStatusCode: 422
          })
        }
        parsed = result.data
      } catch {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_422,
          responseStatusCode: 422
        })
      }

      let updatedStatus: Awaited<
        ReturnType<typeof updateStatusInteractionPolicyFromUserInput>
      >
      try {
        updatedStatus = await updateStatusInteractionPolicyFromUserInput({
          statusId,
          currentActor,
          quoteApprovalPolicy: parsed.quote_approval_policy,
          operationId: parsed.operation_id ?? parsed.operationId,
          database
        })
      } catch (error) {
        // The setting may be saved but its federation or Bluesky jobs were
        // not queued; the client retries (the change is idempotent).
        logger.error({
          message: 'Could not update a status interaction policy',
          actorId: currentActor.id,
          statusId,
          err: toLoggableError(error)
        })
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_500,
          responseStatusCode: 500
        })
      }
      // null = not found, not owned, or not a Note/Poll — author-only.
      if (!updatedStatus) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_403,
          responseStatusCode: 403
        })
      }

      const mastodonStatus = await getMastodonStatus(
        database,
        updatedStatus,
        currentActor.id
      )
      if (!mastodonStatus) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_500,
          responseStatusCode: 500
        })
      }

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: mastodonStatus
      })
    }
  ),
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { statusId: params?.id || 'unknown' }
    }
  }
)
