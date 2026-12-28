import { Database } from '@/lib/database/types'
import { Status, StatusType } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'

const getRouteMapIds = (status: Status | null) =>
  status?.type === StatusType.enum.Note
    ? status.attachments
        .filter(({ isRouteMap }) => isRouteMap)
        .map(({ id }) => id)
        .sort()
        .join()
    : ''

/**
 * Call it before the ActivityPub form of `statuses` leaves this server, in a
 * delivery (also inside a QuoteRequest) or in the answer to a fetch: other
 * servers can have a copy from then on, so a later change of a route map has
 * to reach them. Every way to a remote copy passes one of the two. A boost, a
 * reply or a like needs one of them first.
 *
 * A job that changed the map since `statuses` were read took the post for
 * unsent and told nobody, so the post then owes the Update.
 */
export const clearCreatedUnsent = async (
  database: Database,
  statuses: Status[]
): Promise<void> => {
  // The answer for a boost holds the boosted post.
  for (const status of statuses.map(getOriginalStatus)) {
    if (!status.createdUnsent) continue

    const statusId = status.id
    await database.clearStatusCreatedUnsent({ statusId })
    const current = await database.getStatus({ statusId, withReplies: false })
    if (getRouteMapIds(current) !== getRouteMapIds(status)) {
      await database.setStatusRouteMapUpdateOwed({ statusId, owed: true })
    }
  }
}
