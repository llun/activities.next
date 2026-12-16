import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { FILL_BLUESKY_POST_VERSIONS_JOB_NAME } from '@/lib/jobs/names'
import { fillBlueskyPostVersions } from '@/lib/services/bluesky/postVersions'
import { JobHandle } from '@/lib/services/queue/type'

const JobData = z.object({ uri: z.string(), cid: z.string() })

// Published by a store of an edited Bluesky post with no history yet
// (postVersionsQueue.ts says when). The write is checked again under a
// per-uri lock, so a duplicate job is a no-op.
export const fillBlueskyPostVersionsJob: JobHandle = createJobHandle(
  FILL_BLUESKY_POST_VERSIONS_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    await fillBlueskyPostVersions(database, parsed.data)
  }
)
