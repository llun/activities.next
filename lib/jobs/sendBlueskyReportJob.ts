import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { SEND_BLUESKY_REPORT_JOB_NAME } from '@/lib/jobs/names'
import { sendBlueskyReport } from '@/lib/services/bluesky/moderation'
import { JobHandle } from '@/lib/services/queue/type'

const JobData = z.object({ reportId: z.string() })

// Published when a report of a Bluesky account or post is filed with
// `forward` (moderation.ts): sends it to Bluesky's moderation service.
export const sendBlueskyReportJob: JobHandle = createJobHandle(
  SEND_BLUESKY_REPORT_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    await sendBlueskyReport(database, parsed.data.reportId)
  }
)
