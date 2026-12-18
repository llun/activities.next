import { Database } from '@/lib/database/types'
import { Status, StatusType } from '@/lib/types/domain/status'

// Drops the reposts of accounts the viewer follows with reposts hidden
// (`follows.reblogs = false`, Mastodon's "Hide boosts"). The Home insert rule
// already skips new ones; this read-time pass also hides the reposts that were
// in Home before the viewer turned them off, as Mastodon's feed does once it
// is rebuilt. Posts those accounts write themselves are kept.
export const filterHiddenReposts = async (
  database: Database,
  actorId: string | undefined,
  statuses: Status[]
): Promise<Status[]> => {
  if (!actorId) return statuses
  const reposterIds = [
    ...new Set(
      statuses
        .filter(
          (status) =>
            status.type === StatusType.enum.Announce &&
            status.actorId !== actorId
        )
        .map((status) => status.actorId)
    )
  ]
  if (reposterIds.length === 0) return statuses

  const hidden = new Set(
    await database.getReblogHiddenTargetActorIds({
      actorId,
      targetActorIds: reposterIds
    })
  )
  if (hidden.size === 0) return statuses
  return statuses.filter(
    (status) =>
      status.type !== StatusType.enum.Announce || !hidden.has(status.actorId)
  )
}
