import { z } from 'zod'

import { createSpaceJob } from '@/lib/jobs/createSpaceJob'
import { NOTIFY_SPACE_REPO_UPDATE_JOB_NAME } from '@/lib/jobs/names'

const JobData = z.object({
  spaceId: z.number().int(),
  did: z.string(),
  firstAttemptAt: z.number()
})

// Published after a hosted account's commit into a space whose authority
// another server hosts, and again by itself for each retry. The delivery reads
// everything else when it runs, so a duplicate job repeats a notice at most.
export const notifySpaceRepoUpdateJob = createSpaceJob(
  NOTIFY_SPACE_REPO_UPDATE_JOB_NAME,
  JobData,
  async () =>
    (await import('@/lib/services/pds/spaces/notify')).deliverPdsSpaceRepoUpdate
)
