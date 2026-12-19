import { Database } from '@/lib/database/types'
import { NOTIFY_POST_ALERT_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { Status, StatusType } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Queues the post alerts of a new local post (`NotifyPostAlertJob`) when any
 * other account follows the author with alerts on; one lookup, and no job
 * for the usual post nobody asked to be alerted about. The job id is the
 * post's, so a repeated call queues one job. Best effort: a queue outage is
 * logged and never fails the post.
 */
export const queuePostAlert = async ({
  database,
  status
}: {
  database: Database
  status: Pick<Status, 'id' | 'actorId' | 'type'>
}): Promise<void> => {
  try {
    if (status.type === StatusType.enum.Announce) return
    const followerIds = await database.getPostAlertFollowerIds({
      targetActorId: status.actorId
    })
    if (!followerIds.some((id) => id !== status.actorId)) return
    await getQueue().publish({
      id: getHashFromString(`${status.id}#post-alert`),
      name: NOTIFY_POST_ALERT_JOB_NAME,
      data: { statusId: status.id }
    })
  } catch (error) {
    logger.error({
      message: 'Post alerts could not be queued',
      statusId: status.id,
      err: toLoggableError(error)
    })
  }
}
