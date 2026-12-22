import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { isCommonJsLoadError } from '@/lib/jobs/isCommonJsLoadError'
import { NOTIFY_SPACE_REPO_UPDATE_JOB_NAME } from '@/lib/jobs/names'
import { JobHandle } from '@/lib/services/queue/type'
import { logger } from '@/lib/utils/logger'

const JobData = z.object({
  spaceId: z.number().int(),
  did: z.string(),
  firstAttemptAt: z.number()
})

// Published after a hosted account's commit into a space whose authority
// another server hosts, and again by itself for each retry. The delivery reads
// everything else when it runs, so a duplicate job repeats a notice at most.
export const notifySpaceRepoUpdateJob: JobHandle = createJobHandle(
  NOTIFY_SPACE_REPO_UPDATE_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return

    let deliverPdsSpaceRepoUpdate: (typeof import('@/lib/services/pds/spaces/notify'))['deliverPdsSpaceRepoUpdate']
    try {
      ;({ deliverPdsSpaceRepoUpdate } =
        await import('@/lib/services/pds/spaces/notify'))
    } catch (error) {
      if (!isCommonJsLoadError(error)) throw error
      logger.warn({
        did: parsed.data.did,
        message:
          'A Spaces write notice needs the app process queue; dropping the job in this worker'
      })
      return
    }

    await deliverPdsSpaceRepoUpdate(database, parsed.data)
  }
)
