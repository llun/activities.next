import type { Status } from '@/lib/types/domain/status'

/** The loaded messages, newest first, and the cursor of the page before them. */
export interface LoadedThread {
  statuses: Status[]
  nextMaxStatusId: string | null
}

const lastIndexIn = (statuses: Status[], ids: Set<string>) =>
  statuses.findLastIndex((status) => ids.has(status.id))

/**
 * Puts a newly fetched newest page over the loaded messages. The page is the
 * truth for the stretch it covers (new, edited and deleted messages alike);
 * older messages already loaded stay, with their cursor. A page that no longer
 * reaches the loaded messages replaces them, so no gap is hidden.
 */
export const mergeNewestPage = (
  loaded: LoadedThread,
  page: LoadedThread
): LoadedThread => {
  if (!page.nextMaxStatusId) return page
  const pageIds = new Set(page.statuses.map((status) => status.id))
  const lastShared = lastIndexIn(loaded.statuses, pageIds)
  if (lastShared === -1) return page
  const older = loaded.statuses.slice(lastShared + 1)
  if (older.length === 0) return page
  return {
    statuses: [...page.statuses, ...older],
    nextMaxStatusId: loaded.nextMaxStatusId
  }
}

/**
 * The messages from other people in `page` that were not loaded yet, newest
 * first. One older than everything loaded (the page reaches further back after
 * a delete) is not new.
 */
export const getArrivedStatuses = (
  loaded: Status[],
  page: Status[],
  currentActorId: string
): Status[] => {
  const loadedIds = new Set(loaded.map((status) => status.id))
  const lastShared = lastIndexIn(page, loadedIds)
  return (lastShared === -1 ? page : page.slice(0, lastShared)).filter(
    (status) => !loadedIds.has(status.id) && status.actorId !== currentActorId
  )
}
