import { Database } from '@/lib/database/types'
import { Status, StatusType } from '@/lib/types/domain/status'

interface DropGroupedBlueskyCopiesParams {
  database: Database
  actorId?: string
  // A batch that already went through the feed's filter chain.
  statuses: Status[]
  // Every status the batch scanned before filtering: a fediverse post among
  // them that is not in `statuses` was filtered out, so its copy stays.
  scannedStatusIds: Set<string>
  // Which of the given ids this feed holds for the viewer.
  feedMemberIds: (statusIds: string[]) => Promise<Set<string>>
  // The feed's own filter chain, run on a fediverse post read by id.
  filterStatuses: (statuses: Status[]) => Promise<Status[]>
}

/**
 * Drops the Bluesky copy Q of a grouped pair (getBlueskyPostPairs) from a
 * filtered batch when its fediverse post P is in the same feed and survives
 * the same filters, so the pair shows once, as P. Any other Q stays: P is not
 * in this feed (Noor follows only the Bluesky account) or a block, mute,
 * moderation or hide filter took P out. P is looked up by id, so the answer
 * is the same whichever page P and Q land on.
 */
export const dropGroupedBlueskyCopies = async ({
  database,
  actorId,
  statuses,
  scannedStatusIds,
  feedMemberIds,
  filterStatuses
}: DropGroupedBlueskyCopiesParams): Promise<Status[]> => {
  const copies = statuses.filter(
    (status) =>
      status.type !== StatusType.enum.Announce && status.network === 'bluesky'
  )
  if (copies.length === 0) return statuses
  const pairs = await database.getBlueskyPostPairs({
    statusIds: copies.map((status) => status.id)
  })
  const originalOf = new Map<string, string>()
  for (const pair of pairs) {
    if (pair.blueskyStatusId) {
      originalOf.set(pair.blueskyStatusId, pair.apStatusId)
    }
  }
  if (originalOf.size === 0) return statuses

  const shownOriginals = new Set(statuses.map((status) => status.id))
  const unscanned = [...new Set(originalOf.values())].filter(
    (id) => !scannedStatusIds.has(id)
  )
  const members = unscanned.length > 0 ? await feedMemberIds(unscanned) : null
  if (members && members.size > 0) {
    const originals = await database.getStatusesByIds({
      statusIds: [...members],
      currentActorId: actorId
    })
    for (const status of await filterStatuses(originals)) {
      shownOriginals.add(status.id)
    }
  }
  return statuses.filter((status) => {
    const originalId = originalOf.get(status.id)
    return !originalId || !shownOriginals.has(originalId)
  })
}
