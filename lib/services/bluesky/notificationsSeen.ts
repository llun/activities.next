// Clears a linked Bluesky account's unread count when notifications are read
// here. It reads one page of the account's notifications from its PDS, finds
// the newest one this server copied and the user has read, and moves Bluesky's
// seenAt to that item's indexedAt: never to a later local time, and never back.
// Best-effort: it never throws and never fails the local mark-read.
import { isValidDatetime } from '@atproto/syntax'

import type { Database } from '@/lib/database/types'
import type { Notification } from '@/lib/types/database/operations'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { BlueskySessionChangedError, getBlueskyAgent } from './agent'
import { createBlueskyLock } from './client'
import { notificationSpec, parseCandidate } from './notifications'
import { isBlueskyAllowed } from './policy'
import { blueskyActorId, optionalString } from './records'

const PAGE_LIMIT = 50
const MATCH_SCAN_LIMIT = 100
// A local notification is stored after Bluesky indexed the item it came from;
// this allows for the two clocks disagreeing by a little.
const CLOCK_SLACK_MS = 60 * 1000

// A datetime's milliseconds and the digits past them, so two times within the
// same millisecond still order. Null for anything but an atproto datetime.
type TimeKey = { ms: number; rest: number }
const timeKey = (value: string | undefined): TimeKey | null => {
  if (!value || !isValidDatetime(value)) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  const fraction = value.match(/\.(\d+)/)?.[1] ?? ''
  return { ms, rest: Number(fraction.slice(3, 12).padEnd(9, '0')) }
}
const isAfter = (a: TimeKey, b: TimeKey) =>
  a.ms !== b.ms ? a.ms > b.ms : a.rest > b.rest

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

    // One at a time per account: a slower call that read an older seenAt must
    // not overwrite a newer one.
    await createBlueskyLock(database)(
      `notifications-seen:${account.did}`,
      async () => {
        const response = await agent.get<{
          notifications?: unknown
          seenAt?: unknown
        }>('app.bsky.notification.listNotifications', { limit: PAGE_LIMIT })
        const blueskySeenAt = timeKey(optionalString(response?.seenAt))
        // A seenAt that is there but unreadable must not let it move back.
        if (response?.seenAt != null && !blueskySeenAt) return
        // Only what the sync has copied here: after the link and up to its
        // watermark. Anything else has no notification here to be read.
        const copiedAfter = account.createdAt
        const copiedUpTo = account.notificationsSeenAt
        if (copiedUpTo === null) return
        const items = (
          Array.isArray(response?.notifications) ? response.notifications : []
        ).slice(0, PAGE_LIMIT)

        let newest: { time: TimeKey; value: string } | null = null
        for (const item of items) {
          if (!isRecord(item)) continue
          const value = optionalString(item.indexedAt)
          const time = timeKey(value)
          if (!value || !time) continue
          if (time.ms <= copiedAfter || time.ms > copiedUpTo) continue
          // Already seen on Bluesky, or no newer than one already found.
          if (blueskySeenAt && !isAfter(time, blueskySeenAt)) continue
          if (newest && !isAfter(time, newest.time)) continue
          const candidate = parseCandidate(item, agent.did)
          if (!candidate) continue

          // The status the sync stored for the post (its record row), not one
          // derived from the uri: a notification exists only if it is stored.
          let statusId: string | undefined
          if (candidate.reason !== 'follow') {
            const record = await database.getBlueskyRecordByUri({
              uri: candidate.postUri
            })
            if (!record) continue
            statusId = record.statusId
          }
          const { type } = notificationSpec(candidate.reason, null, null)
          const existing = await database.getNotifications({
            actorId: actor.id,
            sourceActorId: blueskyActorId(candidate.authorDid),
            types: [type],
            includeFiltered: true,
            limit: MATCH_SCAN_LIMIT
          })
          // Only a notification stored after this item was indexed came from
          // it: a refollow or a like again is deduplicated into the earlier
          // row, which the user's read of that row does not cover.
          const seen = existing.some(
            (row) =>
              (row.statusId ?? undefined) === statusId &&
              time.ms <= row.createdAt + CLOCK_SLACK_MS &&
              isRead(row)
          )
          if (seen) newest = { time, value }
        }

        if (!newest) return
        // The item's own indexedAt string, so no precision is lost.
        await agent.post('app.bsky.notification.updateSeen', {
          seenAt: newest.value
        })
      }
    )
  } catch (error) {
    if (error instanceof BlueskySessionChangedError) return
    logger.warn({
      message: 'Could not clear the Bluesky unread count',
      actorId: actor.id,
      err: toLoggableError(error)
    })
  }
}
