import type { Database } from '@/lib/database/types'
import {
  blueskyWriteKind,
  failedBlueskyReplyStatusIdOf
} from '@/lib/services/bluesky/replyFailedGroupKey'
import type { GroupedNotification } from '@/lib/services/notifications/groupNotifications'

// What a `bluesky_reply_failed` row shows: the reply Bluesky did not take, so
// its author can copy the text, and the reason it gave.
export interface FailedBlueskyReply {
  text: string
  reason: string | null
  // A quote of a Bluesky post that replied to nothing is called a quote.
  kind: 'reply' | 'quote'
}

export const resolveFailedBlueskyReply = async (
  database: Database,
  notification: Pick<GroupedNotification, 'type' | 'groupKey'>,
  actorId: string
): Promise<FailedBlueskyReply | undefined> => {
  if (notification.type !== 'bluesky_reply_failed') return undefined
  const statusId = failedBlueskyReplyStatusIdOf(notification.groupKey)
  if (!statusId) return undefined
  const write = await database.getBlueskyReplyWrite({ statusId })
  // Only the reply's own author ever reads its text here.
  if (!write || write.actorId !== actorId || write.state !== 'failed') {
    return undefined
  }
  return {
    text: write.text,
    reason: write.error,
    kind: blueskyWriteKind(write.record)
  }
}
