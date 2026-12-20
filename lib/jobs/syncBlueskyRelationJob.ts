import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { SYNC_BLUESKY_RELATION_JOB_NAME } from '@/lib/jobs/names'
import { syncBlueskyRelation } from '@/lib/services/bluesky/moderation'
import { JobHandle } from '@/lib/services/queue/type'

const JobData = z.object({
  actorId: z.string(),
  targetActorId: z.string(),
  kind: z.enum(['block', 'mute'])
})

// Published when a Bluesky account is blocked, unblocked, muted or unmuted
// here (moderation.ts). It reads the block or mute again under a lock, so a
// duplicate or late job writes the latest state.
export const syncBlueskyRelationJob: JobHandle = createJobHandle(
  SYNC_BLUESKY_RELATION_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    const { actorId, targetActorId, kind } = parsed.data
    await syncBlueskyRelation(database, actorId, targetActorId, kind)
  }
)
