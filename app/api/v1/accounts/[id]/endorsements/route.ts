import { z } from 'zod'

import {
  OptionalOAuthGuard,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { resolveActorIdParam } from '@/lib/services/mastodon/resolveClientId'
import { Scope } from '@/lib/types/database/operations'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { clampedLimit } from '@/lib/utils/clampedLimit'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_400,
  apiCorsError,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

const EndorsementsQueryParams = z.object({
  max_id: z.string().optional(),
  since_id: z.string().optional(),
  min_id: z.string().optional(),
  limit: clampedLimit(80, 40)
})

// GET /api/v1/accounts/:id/endorsements — accounts the given account features.
// https://docs.joinmastodon.org/methods/accounts/#endorsements
// Public with optional auth; returns Account[].
export const GET = traceApiRoute(
  'getAccountEndorsements',
  OptionalOAuthGuard<Params>(
    [Scope.enum.read, Scope.enum['read:accounts']],
    async (req, context) => {
      const { database, currentActor, params } = context
      const encodedAccountId = (await params).id
      if (!encodedAccountId) return apiCorsError(req, CORS_HEADERS, 400)

      const id = await resolveActorIdParam(database, encodedAccountId)
      // Bluesky accounts are shown to signed-in viewers only, matching
      // GET /api/v1/accounts/:id.
      if (!currentActor && isBlueskyId(id)) {
        return apiCorsError(req, CORS_HEADERS, 404)
      }
      const actor = await database.getActorFromId({ id })
      if (!actor || (!currentActor && isBlueskyId(actor.id))) {
        return apiCorsError(req, CORS_HEADERS, 404)
      }

      const parsed = EndorsementsQueryParams.safeParse(
        Object.fromEntries(new URL(req.url).searchParams.entries())
      )
      if (!parsed.success) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }

      const {
        limit,
        max_id: maxId,
        min_id: minId,
        since_id: sinceId
      } = parsed.data

      const ordered = await database.getEndorsements({
        actorId: id,
        limit,
        maxId,
        minId,
        sinceId
      })
      const accountsById = new Map(
        (
          await database.getMastodonActorsFromIds({
            ids: ordered.map((e) => e.targetActorId),
            ...(currentActor ? { signedIn: true } : {})
          })
        ).map((account) => [account.url, account])
      )
      const accounts = ordered
        .map((e) => accountsById.get(e.targetActorId))
        .filter((account): account is NonNullable<typeof account> =>
          Boolean(account)
        )

      const host = headerHost(req.headers)
      const links: string[] = []
      if (host && ordered.length > 0) {
        // Percent-encoded: the router hands the id over already decoded, and
        // the resolver accepts a raw http(s) URI as an id form, so the raw
        // value would emit a Link URL that does not route back here.
        const pathBase = `/api/v1/accounts/${encodeURIComponent(encodedAccountId)}/endorsements`
        const buildLink = (cursorName: 'max_id' | 'min_id', value: string) => {
          const linkParams = new URLSearchParams()
          linkParams.set('limit', `${limit}`)
          linkParams.set(cursorName, value)
          return `<https://${host}${pathBase}?${linkParams.toString()}>; rel="${cursorName === 'max_id' ? 'next' : 'prev'}"`
        }
        links.push(buildLink('max_id', ordered[ordered.length - 1].id))
        links.push(buildLink('min_id', ordered[0].id))
      }

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: accounts,
        additionalHeaders: links.length > 0 ? [['Link', links.join(', ')]] : []
      })
    },
    { errorResponse: corsErrorResponse(CORS_HEADERS), matchMode: 'any' }
  ),
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { accountId: params?.id || 'unknown' }
    }
  }
)
