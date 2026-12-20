import { Database } from '@/lib/database/types'
import { enqueueBlueskyRelationSync } from '@/lib/services/bluesky/moderation'

interface ApplyMuteParams {
  database: Database
  actorId: string
  targetActorId: string
  notifications: boolean
  endsAt: number | null
}

/**
 * Mutes an account here. A mute of a Bluesky account without an end also
 * reaches the linked Bluesky account, and one that gets an end is lifted
 * there (Bluesky's mutes have none); a timed mute alone stays here, so a mute
 * made in Bluesky's own app is never undone by it.
 */
export const applyMute = async ({
  database,
  actorId,
  targetActorId,
  notifications,
  endsAt
}: ApplyMuteParams) => {
  const previous = await database.getMute({ actorId, targetActorId })
  const mute = await database.createMute({
    actorId,
    targetActorId,
    notifications,
    endsAt
  })
  // Applied again, a mute without an end is sent again: a mute that could
  // not reach Bluesky before (no permission yet, a refusal) gets there.
  if (endsAt === null || previous?.endsAt === null) {
    await enqueueBlueskyRelationSync(database, actorId, targetActorId, 'mute')
  }
  return mute
}
