import {
  OAuthGuardAnyScope,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { Scope } from '@/lib/types/database/operations'
import { HttpMethod } from '@/lib/utils/http-headers'
import { apiCorsError, apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.DELETE]

type Params = { id: string }

export const OPTIONS = defaultOptions(CORS_HEADERS)

// The author gives up a post that did not go out. One a moderator decided to
// keep back stays on record.
export const DELETE = traceApiRoute(
  'deleteHeldPost',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.write, Scope.enum['write:statuses']],
    async (req, { database, currentActor, params }) => {
      const { id } = await params
      const deleted = await database.deleteHeldPost({
        id,
        actorId: currentActor.id
      })
      return deleted
        ? apiResponse({ req, allowedMethods: CORS_HEADERS, data: {} })
        : apiCorsError(req, CORS_HEADERS, 404)
    },
    { errorResponse: corsErrorResponse(CORS_HEADERS) }
  )
)
