import type { Database } from '@/lib/database/types'
import { blueskyEditNotShownUriOf } from '@/lib/services/bluesky/editNotShownGroupKey'
import { blueskyPostWebUrl } from '@/lib/services/bluesky/records'
import type { GroupedNotification } from '@/lib/services/notifications/groupNotifications'

// What a `bluesky_edit_not_shown` row adds to the post it names: why Bluesky
// kept the earlier version, and where that version is.
export interface BlueskyEditNotShown {
  reason: string | null
  url: string
}

export const resolveBlueskyEditNotShown = async (
  database: Database,
  notification: Pick<GroupedNotification, 'type' | 'groupKey'>,
  actorId: string
): Promise<BlueskyEditNotShown | undefined> => {
  if (notification.type !== 'bluesky_edit_not_shown') return undefined
  const uri = blueskyEditNotShownUriOf(notification.groupKey)
  if (!uri) return undefined
  const edit = await database.getBlueskyPostEdit({ uri })
  // Only the post's own author reads why its copy was not updated.
  if (!edit || edit.actorId !== actorId || edit.state !== 'not_shown') {
    return undefined
  }
  const url = blueskyPostWebUrl(edit.uri)
  return url ? { reason: edit.error, url } : undefined
}
