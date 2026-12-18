import { getUrlPrefix } from '@/lib/services/federation/followersSync/digest'
import { getFollowersSynchronizationUrl } from '@/lib/services/federation/followersSync/outbound'
import { getLocalFollowersOnHost } from '@/lib/services/federation/followersSync/partialCollection'
import { ActivityPubVerifySenderGuard } from '@/lib/services/guards/ActivityPubVerifyGuard'
import {
  OnlyLocalUserGuard,
  OnlyLocalUserGuardParams
} from '@/lib/services/guards/OnlyLocalUserGuard'
import {
  ACTIVITYPUB_CONTENT_TYPE,
  activityPubResponse
} from '@/lib/utils/activityPubContentNegotiation'
import { ACTIVITY_STREAM_URL } from '@/lib/utils/activitystream'
import { apiErrorResponse } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

// FEP-8fcf partial followers collection: the actor's accepted followers whose
// ids are on the signed requester's own `scheme://host`, so a server only ever
// learns which of ITS accounts follow this actor. Unsigned requests get 401
// and blocked domains 403 from the signature guard.
export const GET = traceApiRoute(
  'getActorFollowersSynchronization',
  ActivityPubVerifySenderGuard<OnlyLocalUserGuardParams>((req, context) =>
    OnlyLocalUserGuard(async (database, actor, req) => {
      const prefix = getUrlPrefix(context.verifiedSenderActorId)
      if (!prefix) return apiErrorResponse(401)

      const orderedItems = await getLocalFollowersOnHost({
        database,
        actorId: actor.id,
        prefix
      })
      return activityPubResponse({
        req,
        contentType: ACTIVITYPUB_CONTENT_TYPE,
        additionalHeaders: [['Cache-Control', 'private, no-store']],
        data: {
          '@context': ACTIVITY_STREAM_URL,
          id: getFollowersSynchronizationUrl(actor.id),
          type: 'OrderedCollection',
          totalItems: orderedItems.length,
          orderedItems
        }
      })
    })(req, context)
  )
)
