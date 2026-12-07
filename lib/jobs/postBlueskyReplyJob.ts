import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { POST_BLUESKY_REPLY_JOB_NAME } from '@/lib/jobs/names'
import { postPendingBlueskyReply } from '@/lib/services/bluesky/replyWrite'
import { JobHandle } from '@/lib/services/queue/type'

const JobData = z.object({ statusId: z.string() })

// Published when a reply to a Bluesky post is stored, and again by the
// maintenance sweep for a write that has not moved. The write row is claimed
// inside, so a duplicate job is a no-op.
export const postBlueskyReplyJob: JobHandle = createJobHandle(
  POST_BLUESKY_REPLY_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    await postPendingBlueskyReply(database, parsed.data.statusId)
  }
)
