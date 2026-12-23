import { z } from 'zod'

import { heldPostReference } from '@/lib/services/contentChecks/heldPostReports'
import { reportContent } from '@/lib/services/contentChecks/reportContent'
import { serializeHeldPost } from '@/lib/services/contentChecks/serializeHeldPosts'
import {
  OAuthGuardAnyScope,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { parseStatusRequestBody } from '@/lib/services/statuses/parseStatusRequestBody'
import { Scope } from '@/lib/types/database/operations'
import { HttpMethod } from '@/lib/utils/http-headers'
import { apiCorsError, apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]
const MAX_APPEAL_CHARS = 1_000

const AppealSchema = z.object({
  text: z.string().trim().min(1).max(MAX_APPEAL_CHARS)
})

type Params = { id: string }

export const OPTIONS = defaultOptions(CORS_HEADERS)

// The author asks a moderator to look (again) at a post that was kept back.
export const POST = traceApiRoute(
  'appealHeldPost',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.write, Scope.enum['write:statuses']],
    async (req, { database, currentActor, params }) => {
      const refuse = (error: string) =>
        apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: { error },
          responseStatusCode: 422
        })
      const body = AppealSchema.safeParse(
        await parseStatusRequestBody(req).catch(() => null)
      )
      if (!body.success) {
        return refuse(
          `Say in up to ${MAX_APPEAL_CHARS} characters why this post should go out.`
        )
      }
      const { id } = await params
      const { text } = body.data
      const post = await database.appealHeldPost({
        id,
        actorId: currentActor.id,
        text
      })
      if (!post) {
        const existing = await database.getHeldPost({ id })
        return existing?.actorId === currentActor.id
          ? refuse('This post cannot be appealed, or was appealed already.')
          : apiCorsError(req, CORS_HEADERS, 404)
      }
      await reportContent(database, {
        actorId: currentActor.id,
        comment: `The author appealed against a post being kept back: ${text}\n${heldPostReference(id)}`
      })
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: await serializeHeldPost(database, post, currentActor.account?.id)
      })
    },
    { errorResponse: corsErrorResponse(CORS_HEADERS) }
  )
)
