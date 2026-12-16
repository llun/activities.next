import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { EDIT_BLUESKY_POST_JOB_NAME } from '@/lib/jobs/names'
import { sendBlueskyPostEdit } from '@/lib/services/bluesky/postEdit'
import { JobHandle } from '@/lib/services/queue/type'

const JobData = z.object({ uri: z.string() })

// Published when an edit of a cross-posted post claims its copy's one edit.
// The edit row is re-read under a per-uri lock inside, so a duplicate job is
// a no-op.
export const editBlueskyPostJob: JobHandle = createJobHandle(
  EDIT_BLUESKY_POST_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    await sendBlueskyPostEdit(database, parsed.data.uri)
  }
)
