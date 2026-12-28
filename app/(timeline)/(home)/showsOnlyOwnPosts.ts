import type { Status } from '@/lib/types/domain/status'

/**
 * Whether a feed holds nothing but posts the member wrote (an empty one does
 * too). `ownActorIds` is the profile, and its Bluesky one when linked. A repost
 * shows somebody else's post, so it does not count as theirs.
 */
export const showsOnlyOwnPosts = (
  statuses: Pick<Status, 'actorId' | 'type'>[],
  ownActorIds: (string | undefined)[]
): boolean =>
  statuses.every(
    (status) =>
      ownActorIds.includes(status.actorId) && status.type !== 'Announce'
  )
