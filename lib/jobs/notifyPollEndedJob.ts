import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { NOTIFY_POLL_ENDED_JOB_NAME } from '@/lib/jobs/names'
import { notifyPollEnded } from '@/lib/services/notifications/notifyPollEnded'
import { JobHandle } from '@/lib/services/queue/type'

export const JobData = z.object({
  statusId: z.string(),
  // The deadline this run is for; a run for an earlier deadline does nothing.
  endAt: z.number()
})

/**
 * A poll's deadline has passed: notify its local voters and its local author
 * (`notifyPollEnded`). Queued by `queuePollEndedNotification` for the poll's
 * `endAt`; a run for a deadline that has since moved does nothing, and the run
 * queued for the new deadline notifies.
 */
export const notifyPollEndedJob: JobHandle = createJobHandle(
  NOTIFY_POLL_ENDED_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    await notifyPollEnded({
      database,
      statusId: parsed.data.statusId,
      endAt: parsed.data.endAt
    })
  }
)
