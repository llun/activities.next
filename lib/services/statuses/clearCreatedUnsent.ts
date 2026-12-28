import { Database } from '@/lib/database/types'
import { Status, StatusType } from '@/lib/types/domain/status'

/**
 * Call it before the ActivityPub form of `statuses` leaves this server, in a
 * delivery or in the answer to a fetch: other servers can have a copy from
 * then on, so a later change of a route map has to reach them. Every way to a
 * remote copy passes one of the two. A boost, a reply or a like needs a fetch
 * first.
 */
export const clearCreatedUnsent = async (
  database: Database,
  statuses: Status[]
): Promise<void> => {
  for (const status of statuses) {
    if (status.type !== StatusType.enum.Announce && status.createdUnsent) {
      await database.clearStatusCreatedUnsent({ statusId: status.id })
    }
  }
}
