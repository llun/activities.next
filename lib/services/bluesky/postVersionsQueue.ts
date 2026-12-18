// When a stored Bluesky post asks for its earlier versions
// (FillBlueskyPostVersionsJob, postVersions.ts). Kept apart from records.ts,
// which calls it, and from postVersions.ts, which imports records.ts.
//
// A post first stored already edited asks once. A later store of it asks
// again while the edit is under a day old and its history is still empty, so
// a failed publish or AppView answer is retried by a later sync. Some empty
// answers are permanent (the AppView no longer lists the version, or a
// version is unreadable), so the asks are throttled like the parent backfill
// (lib/services/statuses/parentBackfill.ts):
// - in this process, at most one ask per post version an hour (a bounded map,
//   oldest dropped first), which also covers the queues that do not
//   deduplicate by id (the in-process NoQueue, Cloud Tasks);
// - across processes, the job id: the version's hash plus the hour, which the
//   database queue and QStash deduplicate on.
import type { Database } from '@/lib/database/types'
import { FILL_BLUESKY_POST_VERSIONS_JOB_NAME } from '@/lib/jobs/names'
import type { Queue } from '@/lib/services/queue/type'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

export const BLUESKY_POST_VERSIONS_COOLDOWN_MS = 60 * 60 * 1000
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_TRACKED_VERSIONS = 10_000

const askedAt = new Map<string, number>()

// Test-only: the cooldown map is module state shared by every test in a file.
export const resetBlueskyPostVersionsQueueForTesting = () => {
  askedAt.clear()
}

export const getBlueskyPostVersionsJobId = (
  uri: string,
  cid: string,
  now: number
) =>
  getHashFromString(
    `${uri}#bluesky-post-versions/${cid}/${Math.floor(
      now / BLUESKY_POST_VERSIONS_COOLDOWN_MS
    )}`
  )

const markAsked = (key: string, now: number) => {
  // Re-inserting keeps the map in asking order, so the first key is the
  // oldest one to drop when the map is full.
  askedAt.delete(key)
  if (askedAt.size >= MAX_TRACKED_VERSIONS) {
    const oldest = askedAt.keys().next().value
    if (oldest !== undefined) askedAt.delete(oldest)
  }
  askedAt.set(key, now)
}

/**
 * Queues the earlier versions of a stored Bluesky post when it needs them
 * (see the top of this file). Never throws: the post is stored either way.
 */
export const queueBlueskyPostVersions = async (
  database: Database,
  {
    uri,
    cid,
    statusId,
    editedAt,
    created
  }: {
    uri: string
    cid: string
    statusId: string
    editedAt: number
    created: boolean
  }
): Promise<void> => {
  const now = Date.now()
  const key = `${uri}#${cid}`
  // A store that creates the status always asks: it has no history yet,
  // whatever an earlier status of the same post was marked with.
  const queuedAt = askedAt.get(key)
  if (
    !created &&
    queuedAt !== undefined &&
    now - queuedAt < BLUESKY_POST_VERSIONS_COOLDOWN_MS
  ) {
    return
  }
  if (!created) {
    if (now - editedAt >= RETRY_WINDOW_MS) return
    try {
      if ((await database.getStatusEditHistory({ statusId })).length > 0) {
        // Filled: later stores skip the history read until the window ends.
        markAsked(key, editedAt + RETRY_WINDOW_MS)
        return
      }
    } catch (error) {
      logger.error({
        message: 'Failed to read the edit history of a Bluesky post',
        uri,
        err: toLoggableError(error)
      })
      return
    }
  }
  // Again after the await above: a concurrent store may have asked already.
  const askedMeanwhile = askedAt.get(key)
  if (
    !created &&
    askedMeanwhile !== undefined &&
    now - askedMeanwhile < BLUESKY_POST_VERSIONS_COOLDOWN_MS
  ) {
    return
  }
  markAsked(key, now)

  let queue: Queue
  try {
    // Loaded here, not at the top: the database layer imports records.ts, and
    // the queue module reaches every job, which reach the database layer
    // back. A static import closes that cycle.
    const { getQueue } = await import('@/lib/services/queue')
    queue = getQueue()
  } catch (error) {
    askedAt.delete(key)
    logger.error({
      message: 'Failed to fill the earlier versions of a Bluesky post',
      uri,
      err: toLoggableError(error)
    })
    return
  }
  const publish = (async () => {
    await queue.publish({
      id: getBlueskyPostVersionsJobId(uri, cid, now),
      name: FILL_BLUESKY_POST_VERSIONS_JOB_NAME,
      data: { uri, cid }
    })
  })().catch((error) => {
    // A queue that refused the job lets the next store try again rather
    // than wait out the hour. Under NoQueue the job itself ran and failed,
    // so the version keeps its cooldown.
    if (!queue.runsInline) askedAt.delete(key)
    logger.error({
      message: 'Failed to fill the earlier versions of a Bluesky post',
      uri,
      err: toLoggableError(error)
    })
  })
  // Under the inline NoQueue the job runs in this process: the store does not wait on
  // the AppView for it.
  if (queue.runsInline) {
    void publish
    return
  }
  await publish
}
