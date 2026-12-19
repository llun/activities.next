import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { SYNCHRONIZE_FOLLOWERS_JOB_NAME } from '@/lib/jobs/names'
import { synchronizeFollowers } from '@/lib/services/federation/followersSync/synchronize'
import { JobHandle } from '@/lib/services/queue/type'
import { logger } from '@/lib/utils/logger'

export const SynchronizeFollowersJobData = z.object({
  actorId: z.string(),
  url: z.string().url(),
  digest: z.string().regex(/^[0-9a-f]{64}$/)
})

// FEP-8fcf followers synchronization, queued by an inbox that received a
// `Collection-Synchronization` header whose digest differs from ours.
export const synchronizeFollowersJob: JobHandle = createJobHandle(
  SYNCHRONIZE_FOLLOWERS_JOB_NAME,
  async (database, message) => {
    const parsed = SynchronizeFollowersJobData.safeParse(message.data)
    if (!parsed.success) {
      logger.warn({
        message: 'Dropped a malformed followers synchronization job',
        jobId: message.id
      })
      return
    }
    await synchronizeFollowers({
      database,
      ...parsed.data,
      messageId: message.id
    })
  }
)
