import type { Database } from '@/lib/database/types'
import { notifyAdminReport } from '@/lib/services/notifications/notifyAdminReport'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Files a report about a profile on the server's own behalf, so that what the
 * checks found waits for a moderator where every other report does. It never
 * throws: the finding itself is stored or already acted on by then.
 */
export const reportContent = async (
  database: Database,
  {
    actorId,
    comment,
    statusIds = []
  }: { actorId: string; comment: string; statusIds?: string[] }
): Promise<void> => {
  try {
    const reporter = await database.getFederationSigningActor()
    if (!reporter) throw new Error('This server has no actor to report as')
    const report = await database.createReport({
      actorId: reporter.id,
      targetActorId: actorId,
      category: 'violation',
      comment,
      statusIds
    })
    await notifyAdminReport({ database, report })
  } catch (error) {
    logger.error({
      message: 'Failed to report what a content check found',
      actorId,
      statusIds,
      err: toLoggableError(error)
    })
  }
}
