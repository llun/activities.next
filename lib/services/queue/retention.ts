import { getConfig, getMaintenanceConfig } from '@/lib/config'
import { getEffectiveQueueConfig } from '@/lib/config/queue'
import { Database } from '@/lib/database/types'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

const DAY_MS = 24 * 60 * 60 * 1000
// Bounded per sweep: a backlog drains over a few sweeps without one long delete.
const RETENTION_BATCHES_PER_SWEEP = 10
const RETENTION_BATCH_SIZE = 500

const purgeInBatches = async (
  purge: (params: { olderThan: Date; limit: number }) => Promise<number>,
  olderThan: Date
): Promise<number> => {
  let total = 0
  for (let batch = 0; batch < RETENTION_BATCHES_PER_SWEEP; batch++) {
    const removed = await purge({ olderThan, limit: RETENTION_BATCH_SIZE })
    total += removed
    if (removed < RETENTION_BATCH_SIZE) break
  }
  return total
}

/**
 * Deletes dead-lettered jobs and database-queue rows older than the queue
 * retention (`ACTIVITIES_QUEUE_RETENTION_DAYS`, 15 days by default), so a job
 * that can never succeed does not stay in the queue forever. Under the
 * database queue only failed rows go: the runner still runs a due pending or
 * processing row, and after an outage longer than the retention those rows are
 * waiting, not stuck. Other queues purge those too, since no runner reads
 * queue_jobs there. Each table is purged and logged on its own; a failure is
 * logged and retried next sweep.
 */
export const purgeExpiredQueueJobs = async (
  database: Database,
  now: number = Date.now()
): Promise<void> => {
  const { queueRetentionDays } = getMaintenanceConfig()
  const olderThan = new Date(now - queueRetentionDays * DAY_MS)
  const failedOnly =
    getEffectiveQueueConfig(getConfig().queue)?.type === 'database'
  try {
    const removed = await purgeInBatches(
      (params) => database.purgeDeadLetterJobs(params),
      olderThan
    )
    if (removed > 0) {
      logger.info({
        message: 'Purged dead letter jobs past the queue retention',
        count: removed,
        retentionDays: queueRetentionDays
      })
    }
  } catch (error) {
    logger.error({
      message: 'Dead letter job retention sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    const removed = await purgeInBatches(
      (params) => database.purgeStaleQueueJobs({ ...params, failedOnly }),
      olderThan
    )
    if (removed > 0) {
      logger.info({
        message: 'Purged queue jobs past the queue retention',
        count: removed,
        retentionDays: queueRetentionDays
      })
    }
  } catch (error) {
    logger.error({
      message: 'Queue job retention sweep failed',
      err: toLoggableError(error)
    })
  }
}
