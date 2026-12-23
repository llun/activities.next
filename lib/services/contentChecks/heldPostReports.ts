import type { Report } from '@/lib/database/domains/report/types'
import type { Database } from '@/lib/database/types'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/** Ends a report the server files about a kept-back post, and names the post. */
export const heldPostReference = (id: string) => `Held post: ${id}`

/**
 * The kept-back post a report is about, or null for any other report. Only the
 * server's own reports count: a member can write the same words.
 */
export const getReportedHeldPostId = async (
  database: Database,
  { actorId, comment }: Pick<Report, 'actorId' | 'comment'>
): Promise<string | null> => {
  const id = comment.match(/(?:^|\s)Held post: ([0-9a-f-]{36})$/)?.[1]
  if (!id) return null
  const server = await database.getFederationSigningActor()
  return server?.id === actorId ? id : null
}

/**
 * Closes the reports about a kept-back post once a moderator decided on it. It
 * never throws: the decision stands, and an open report can be closed by hand.
 */
export const resolveHeldPostReports = async (
  database: Database,
  {
    id,
    actorId,
    moderatorActorId
  }: { id: string; actorId: string; moderatorActorId: string }
): Promise<void> => {
  try {
    const reports = await database.getAdminReports({
      targetActorId: actorId,
      resolved: false,
      limit: 100
    })
    for (const report of reports) {
      if (!report.comment.endsWith(heldPostReference(id))) continue
      if ((await getReportedHeldPostId(database, report)) !== id) continue
      await database.setReportResolution({
        reportId: report.id,
        resolved: true,
        actionTakenByActorId: moderatorActorId
      })
    }
  } catch (error) {
    logger.error({
      message: 'Failed to close the reports about a held post',
      heldPostId: id,
      err: toLoggableError(error)
    })
  }
}
