import { Database } from '@/lib/database/types'
import { Status } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'

/**
 * Call it before the ActivityPub form of `statuses` leaves this server, in a
 * delivery (also inside a QuoteRequest) or in the answer to a fetch: other
 * servers can have a copy from then on, so a later change of a route map has
 * to reach them. Every way to a remote copy passes one of the two. A boost, a
 * reply or a like needs one of them first.
 */
export const clearCreatedUnsent = async (
  database: Database,
  statuses: Status[]
): Promise<void> => {
  // The answer for a boost holds the boosted post.
  for (const status of statuses.map(getOriginalStatus)) {
    if (status.createdUnsent) {
      await database.clearStatusCreatedUnsent({ statusId: status.id })
    }
  }
}
