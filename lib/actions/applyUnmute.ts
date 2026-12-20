import { Database } from '@/lib/database/types'
import { enqueueBlueskyRelationSync } from '@/lib/services/bluesky/moderation'

interface ApplyUnmuteParams {
  database: Database
  actorId: string
  targetActorId: string
}

/**
 * Unmutes an account here, and on the linked Bluesky account when the mute
 * had no end (only those reach Bluesky). Answers the removed mute, or null.
 */
export const applyUnmute = async ({
  database,
  actorId,
  targetActorId
}: ApplyUnmuteParams) => {
  const deleted = await database.deleteMute({ actorId, targetActorId })
  if (deleted?.endsAt === null) {
    await enqueueBlueskyRelationSync(database, actorId, targetActorId, 'mute')
  }
  return deleted
}
