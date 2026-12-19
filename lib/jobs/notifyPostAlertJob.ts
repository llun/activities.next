import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { NOTIFY_POST_ALERT_JOB_NAME } from '@/lib/jobs/names'
import { notifyPostAlert } from '@/lib/services/notifications/notifyPostAlert'
import { JobHandle } from '@/lib/services/queue/type'

export const JobData = z.object({
  statusId: z.string()
})

/**
 * Sends the post alerts of a new local post (`notifyPostAlert`), queued by
 * `queuePostAlert` so the post's request does not wait on every follower's
 * checks. A post that is gone by then alerts no one.
 */
export const notifyPostAlertJob: JobHandle = createJobHandle(
  NOTIFY_POST_ALERT_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    const status = await database.getStatus({
      statusId: parsed.data.statusId,
      withReplies: false
    })
    if (!status) return
    await notifyPostAlert({ database, status })
  }
)
