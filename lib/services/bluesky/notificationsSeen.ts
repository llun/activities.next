// Clears a linked Bluesky account's unread count when notifications are read
// here. It reads one page of the account's notifications from its PDS, finds
// the newest one this server copied and the user has read, and moves Bluesky's
// seenAt to that item's indexedAt: never to a later local time, and never back.
// Best-effort: it never throws and never fails the local mark-read.
import type { Database } from '@/lib/database/types'
import type { Notification } from '@/lib/types/database/operations'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { BlueskySessionChangedError, getBlueskyAgent } from './agent'
import { notificationSpec, parseCandidate } from './notifications'
import { isBlueskyAllowed } from './policy'
import { blueskyActorId, optionalString } from './records'

const PAGE_LIMIT = 50
const MATCH_SCAN_LIMIT = 100

export const markBlueskyNotificationsSeen = async (
  database: Database,
  actor: Actor,
  isRead: (notification: Notification) => boolean
): Promise<void> => {
  try {
    if (!(await isBlueskyAllowed(database))) return
    const account = await database.getBlueskyAccount({ actorId: actor.id })
    if (!account) return
    const agent = await getBlueskyAgent(database, actor)
    if (!agent || agent.did !== account.did) return

    const response = await agent.get<{
      notifications?: unknown
      seenAt?: unknown
    }>('app.bsky.notification.listNotifications', { limit: PAGE_LIMIT })
    const blueskySeenAt = Date.parse(optionalString(response?.seenAt) ?? '')
    const items = Array.isArray(response?.notifications)
      ? response.notifications
      : []

    let newest: number | null = null
    for (const item of items) {
      if (!isRecord(item)) continue
      const candidate = parseCandidate(item, agent.did)
      if (!candidate) continue
      const indexedAt = Date.parse(optionalString(item.indexedAt) ?? '')
      if (!Number.isFinite(indexedAt)) continue

      const { type } = notificationSpec(candidate.reason, null, null)
      // The status the sync stored for the post (its record row), not one
      // derived from the uri: a notification exists only if the post is stored.
      let statusId: string | undefined
      if (candidate.reason !== 'follow') {
        const record = await database.getBlueskyRecordByUri({
          uri: candidate.postUri
        })
        if (!record) continue
        statusId = record.statusId
      }
      const existing = await database.getNotifications({
        actorId: actor.id,
        sourceActorId: blueskyActorId(candidate.authorDid),
        types: [type],
        includeFiltered: true,
        limit: MATCH_SCAN_LIMIT
      })
      const notification = existing.find(
        (row) => (row.statusId ?? undefined) === statusId
      )
      if (notification && isRead(notification)) {
        newest = newest === null ? indexedAt : Math.max(newest, indexedAt)
      }
    }

    if (newest === null) return
    if (Number.isFinite(blueskySeenAt) && newest <= blueskySeenAt) return
    await agent.post('app.bsky.notification.updateSeen', {
      seenAt: new Date(newest).toISOString()
    })
  } catch (error) {
    if (error instanceof BlueskySessionChangedError) return
    logger.warn({
      message: 'Could not clear the Bluesky unread count',
      actorId: actor.id,
      err: toLoggableError(error)
    })
  }
}
