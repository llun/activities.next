import type { Actor } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import {
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_PUBLIC_COMPACT
} from '@/lib/utils/activitystream'
import {
  getTrustedFollowersUrl,
  isFollowersCollection
} from '@/lib/utils/getVisibility'

// An addressee that is an account rather than a collection. `followersUrl` is
// the author's own followers URL when known (see getVisibility).
const isActorRecipient = (recipient: string, followersUrl?: string | null) =>
  recipient !== ACTIVITY_STREAM_PUBLIC &&
  recipient !== ACTIVITY_STREAM_PUBLIC_COMPACT &&
  !isFollowersCollection(recipient, followersUrl)

// Who a direct reply in a direct thread goes to besides the accounts its text
// mentions: the parent's author, as Mastodon addresses the in-reply-to account.
// The parent's other recipients are NOT copied, so someone the author left out
// of the text does not receive it (clients pre-fill every participant's
// mention). A self-reply has no other author; when its text names nobody it
// keeps the parent's own recipients instead of going to nobody. The current
// actor is never one of them.
export const getDirectThreadRecipients = (
  actor: Actor,
  mentionHrefs: string[],
  replyStatus: Status
): string[] => {
  if (replyStatus.actorId !== actor.id) return [replyStatus.actorId]
  if (mentionHrefs.some((href) => href !== actor.id)) return []
  return [...new Set([...replyStatus.to, ...replyStatus.cc])].filter(
    (recipient) =>
      recipient !== actor.id &&
      isActorRecipient(
        recipient,
        getTrustedFollowersUrl(
          replyStatus.actorId,
          replyStatus.actor?.followersUrl
        )
      )
  )
}
