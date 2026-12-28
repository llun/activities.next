import { NOTE_ACTIVITY_CONTEXT } from '@/lib/activities/noteContext'
import {
  OnlyLocalUserGuard,
  OnlyLocalUserGuardHandle
} from '@/lib/services/guards/OnlyLocalUserGuard'
import { AppRouterParams } from '@/lib/services/guards/types'
import { isStatusPubliclyReadable } from '@/lib/services/statusAccess'
import { clearCreatedUnsent } from '@/lib/services/statuses/clearCreatedUnsent'
import { StatusNote, StatusPoll, StatusType } from '@/lib/types/domain/status'
import { activityPubResponse } from '@/lib/utils/activityPubContentNegotiation'
import { apiErrorResponse } from '@/lib/utils/response'
import { toActivityPubObject } from '@/lib/utils/toActivityPubObject'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

type StatusRepliesParams = OnlyLocalUserGuardHandle & {
  statusId: string
}

const ACTIVITYPUB_REPLIES_LIMIT = 100

export const GET = traceApiRoute(
  'getActorStatusReplies',
  OnlyLocalUserGuard(async (database, actor, req, query: unknown) => {
    const { statusId } = await (query as AppRouterParams<StatusRepliesParams>)
      .params
    const status = await database.getActorStatusFromPathSegment({
      actorId: actor.id,
      pathSegment: statusId,
      withReplies: false
    })
    if (!status) return apiErrorResponse(404)
    if (!isStatusPubliclyReadable(status)) return apiErrorResponse(404)
    if (status.type === StatusType.enum.Announce) return apiErrorResponse(404)

    const [replies, totalReplies] = await Promise.all([
      database.getStatusReplies({
        statusId: status.id,
        url: status.url,
        publicOnly: true,
        limit: ACTIVITYPUB_REPLIES_LIMIT
      }),
      database.getStatusRepliesCount({
        statusId: status.id,
        url: status.url,
        publicOnly: true
      })
    ])

    // Keep this object-level visibility check as a backstop for stale or
    // malformed recipient rows after the database publicOnly filter.
    const publicReplies = replies.filter(
      (reply): reply is StatusNote | StatusPoll =>
        reply.type !== StatusType.enum.Announce &&
        isStatusPubliclyReadable(reply)
    )

    await clearCreatedUnsent(database, publicReplies)
    return activityPubResponse({
      req,
      data: {
        // The items come from toActivityPubObject, which emits the FEP-044f
        // quote aliases, an attachment's blurhash/focalPoint, the Hashtag/Emoji
        // tag types and a poll's votersCount; a receiver that compacts drops
        // any undefined term. The note context declares all of them.
        '@context': NOTE_ACTIVITY_CONTEXT,
        id: `${status.id}/replies`,
        type: 'Collection',
        totalItems: totalReplies,
        items: publicReplies.map((reply) => toActivityPubObject(reply))
      }
    })
  })
)
