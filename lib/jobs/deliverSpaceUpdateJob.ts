import { z } from 'zod'

import { createSpaceJob } from '@/lib/jobs/createSpaceJob'
import { DELIVER_SPACE_UPDATE_JOB_NAME } from '@/lib/jobs/names'

const JobData = z.object({
  spaceId: z.number().int(),
  spaceRev: z.string(),
  prevSpaceRev: z.string().nullable()
})

// Published after each change of the writers of a space hosted here that has
// registered sync services. Best effort, so it never publishes itself again.
export const deliverSpaceUpdateJob = createSpaceJob(
  DELIVER_SPACE_UPDATE_JOB_NAME,
  JobData,
  async () =>
    (await import('@/lib/services/pds/spaces/syncers')).deliverPdsSpaceUpdate
)
