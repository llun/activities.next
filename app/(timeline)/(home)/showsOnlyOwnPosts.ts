import type { Status } from '@/lib/types/domain/status'

/**
 * Whether a feed holds nothing but posts the member wrote (an empty one does
 * too). A repost shows somebody else's post, so it does not count as theirs.
 */
export const showsOnlyOwnPosts = (
  statuses: Pick<Status, 'actorId' | 'type'>[],
  actorId: string
): boolean =>
  statuses.every(
    (status) => status.actorId === actorId && status.type !== 'Announce'
  )
