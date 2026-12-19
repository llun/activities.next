import { NOTIFY_POLL_ENDED_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import type { StatusPoll } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Queues the `poll` notification for one second after the poll's deadline.
 * Called when a local poll is created or its deadline changes, when a local
 * account votes (a remote poll's local voters are only known then), and when a
 * remote poll's deadline moves. The job id is the poll and its deadline, so
 * the calls for one deadline collapse into one job; the job itself also skips
 * anyone already notified.
 *
 * Best effort, as `queuePollCloseUpdate`: a scheduling outage must never fail
 * the post, the edit or the vote. It needs a queue that supports delayed
 * messages (the default database queue does).
 */
export const queuePollEndedNotification = async (
  status: Pick<StatusPoll, 'id' | 'endAt'>
): Promise<void> => {
  try {
    await getQueue().publish({
      id: getHashFromString(`${status.id}#poll-ended/${status.endAt}`),
      name: NOTIFY_POLL_ENDED_JOB_NAME,
      data: { statusId: status.id, endAt: status.endAt },
      delaySeconds:
        Math.max(0, Math.ceil((status.endAt - Date.now()) / 1000)) + 1
    })
  } catch (error) {
    logger.error({
      message: 'Poll ended notification could not be queued',
      statusId: status.id,
      err: toLoggableError(error)
    })
  }
}
