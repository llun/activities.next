import type { BlueskyFollow } from '@/lib/database/domains/bluesky/types'
import type { Follow } from '@/lib/types/domain/follow'
import { isBlueskyId } from '@/lib/utils/blueskyId'

export type FollowBackStatus = 'following' | 'requested' | 'not_following'

// The narrow database surface needed to tell whether the viewer already
// follows someone who followed them.
interface FollowBackDatabase {
  getAcceptedOrRequestedFollow(params: {
    actorId: string
    targetActorId: string
  }): Promise<Follow | null>
  getBlueskyFollow(params: {
    actorId: string
    targetActorId: string
  }): Promise<BlueskyFollow | null>
}

/**
 * Whether the viewer already follows the source of a follow notification, so
 * "Follow back" is offered only when it would do something. A Bluesky
 * follower is followed through `bluesky_follows`, never the follows table.
 */
export const resolveFollowBackStatus = async (
  database: FollowBackDatabase,
  actorId: string,
  sourceActorId: string
): Promise<FollowBackStatus> => {
  if (isBlueskyId(sourceActorId)) {
    const follow = await database.getBlueskyFollow({
      actorId,
      targetActorId: sourceActorId
    })
    return follow ? 'following' : 'not_following'
  }
  const follow = await database.getAcceptedOrRequestedFollow({
    actorId,
    targetActorId: sourceActorId
  })
  if (follow?.status === 'Accepted') return 'following'
  if (follow?.status === 'Requested') return 'requested'
  return 'not_following'
}
