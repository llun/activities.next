import { localizeAccount } from '@/lib/services/accounts/localizeAccount'
import { refreshKnownRemoteActor } from '@/lib/services/actors/refreshRemoteActor'
import { isHostedBlueskyActorPublic } from '@/lib/services/bluesky/hostedPublic'
import {
  OptionalOAuthGuard,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { resolveActorIdParam } from '@/lib/services/mastodon/resolveClientId'
import { Scope } from '@/lib/types/database/operations'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { HttpMethod } from '@/lib/utils/http-headers'
import { apiCorsError, apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

// GET /api/v1/accounts/:id — view a single account.
// https://docs.joinmastodon.org/methods/accounts/#get
//
// Mastodon serves this publicly (auth is optional). We use OptionalOAuthGuard so
// a valid token is accepted but never required; the returned Account is the same
// already-public actor profile exposed over ActivityPub/WebFinger.
export const GET = traceApiRoute(
  'getAccount',
  OptionalOAuthGuard<Params>(
    [Scope.enum.read, Scope.enum['read:accounts']],
    async (req, context) => {
      const { database, currentActor, params } = context
      const encodedAccountId = (await params).id
      if (!encodedAccountId) return apiCorsError(req, CORS_HEADERS, 400)
      const id = await resolveActorIdParam(database, encodedAccountId)
      // Bluesky accounts are shown to signed-in viewers only, as in lookup,
      // except an account hosted here while it is active (decision 3).
      if (
        !currentActor &&
        isBlueskyId(id) &&
        !(await isHostedBlueskyActorPublic(database, id))
      ) {
        return apiCorsError(req, CORS_HEADERS, 404)
      }

      // Opening a profile is the moment a client needs current remote data
      // (display name, bio, lock state, follower/following/status counts), so
      // refresh known remote actors here. refreshKnownRemoteActor is a no-op
      // for recently-synced and internal actors, and any failure falls back to
      // the stored profile. Gated on an authenticated viewer and an
      // already-known actor so anonymous requests never trigger remote fetches
      // for arbitrary ids.
      if (currentActor) {
        const persistedActor = await database.getActorFromId({ id })
        if (persistedActor) {
          await refreshKnownRemoteActor({
            database,
            actor: persistedActor,
            signingActor: currentActor
          })
        }
      }

      const actor = await database.getMastodonActorFromId({
        id,
        signedIn: Boolean(currentActor)
      })
      if (!actor) return apiCorsError(req, CORS_HEADERS, 404)
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: localizeAccount(actor, headerHost(req.headers))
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
