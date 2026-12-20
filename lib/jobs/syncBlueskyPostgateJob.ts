import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { SYNC_BLUESKY_POSTGATE_JOB_NAME } from '@/lib/jobs/names'
import { syncBlueskyPostgate } from '@/lib/services/bluesky/postgate'
import { JobHandle } from '@/lib/services/queue/type'

const JobData = z.object({ statusId: z.string() })

// Published when a post's quote setting changes, or when its copy's gate could
// not be written with the copy (postgate.ts). It reads the setting again under
// a lock, so a duplicate job is a no-op.
export const syncBlueskyPostgateJob: JobHandle = createJobHandle(
  SYNC_BLUESKY_POSTGATE_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    await syncBlueskyPostgate(database, parsed.data.statusId)
  }
)
