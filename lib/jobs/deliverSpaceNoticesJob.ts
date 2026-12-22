import { z } from 'zod'

import { createSpaceJob } from '@/lib/jobs/createSpaceJob'
import { DELIVER_SPACE_NOTICES_JOB_NAME } from '@/lib/jobs/names'

const JobData = z.object({
  spaceId: z.number().int(),
  noticeUntil: z.number(),
  attempt: z.number().int().min(0)
})

// Published when registrations of a space are first owed a notice (it was
// deleted, or an update found that they had lapsed), and again by itself for
// each retry. The registrations keep what is owed, so one job serves them all.
export const deliverSpaceNoticesJob = createSpaceJob(
  DELIVER_SPACE_NOTICES_JOB_NAME,
  JobData,
  async () =>
    (await import('@/lib/services/pds/spaces/syncers')).deliverPdsSpaceNotices
)
