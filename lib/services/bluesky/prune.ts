// Prunes stored Bluesky posts nothing here uses once they are older than
// BLUESKY_POST_RETENTION_MS (what counts as used: the domain's prune.ts). Run
// by the maintenance sweep; a pruned post is fetched from Bluesky again when
// someone opens it.
import type { PrunableBlueskyPostCursor } from '@/lib/database/domains/bluesky/prune'
import type { Database } from '@/lib/database/types'
import { logger } from '@/lib/utils/logger'

export const BLUESKY_POST_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const PAGE_SIZE = 200
// Candidates looked at per sweep, so one tick stays short; a backlog drains
// over the next ticks.
const MAX_PAGES_PER_SWEEP = 10

// Where the last sweep stopped, so posts kept by the thread rule (looked at
// on every pass) do not hold back the ones after them. Starts over when a
// pass reaches the end, or when the process restarts.
let resumeAfter: PrunableBlueskyPostCursor | undefined

export const resetBlueskyPruneCursor = () => {
  resumeAfter = undefined
}

/** One bounded pass of the prune. Returns how many posts were deleted. */
export const pruneOldBlueskyPosts = async (
  database: Database,
  now = Date.now(),
  {
    pageSize = PAGE_SIZE,
    maxPages = MAX_PAGES_PER_SWEEP
  }: { pageSize?: number; maxPages?: number } = {}
): Promise<number> => {
  const before = now - BLUESKY_POST_RETENTION_MS
  let deleted = 0
  for (let page = 0; page < maxPages; page++) {
    const candidates = await database.getUnreferencedBlueskyPosts({
      before,
      limit: pageSize,
      after: resumeAfter
    })
    if (candidates.length > 0) {
      const unused = await database.filterBlueskyPostsOutsideOwnThreads({
        statusIds: candidates.map((candidate) => candidate.statusId)
      })
      deleted += await database.deleteUnreferencedBlueskyPosts({
        statusIds: unused,
        before
      })
    }
    if (candidates.length < pageSize) {
      resumeAfter = undefined
      break
    }
    resumeAfter = candidates[candidates.length - 1]
  }
  if (deleted > 0) {
    logger.info({ message: 'Pruned old unused Bluesky posts', count: deleted })
  }
  return deleted
}
