import { getPdsConfig } from '@/lib/config/blueskyPds'
import { DEFAULT_EXPIRED_REMOTE_SIGNATURE_SCHEMES_PRUNE_LIMIT } from '@/lib/database/domains/remoteSignatureScheme/types'
import { Database } from '@/lib/database/types'
import { DELETE_ACTOR_JOB_NAME } from '@/lib/jobs/names'
import { sweepExpiredAccountArchives } from '@/lib/services/accountArchive/expiry'
import { sweepStuckAccountArchives } from '@/lib/services/accountArchive/reaper'
import { sweepStuckAccountImports } from '@/lib/services/accountImport/reaper'
import { sweepLapsedPlans } from '@/lib/services/billing/lapse'
import { sweepBlueskyPostEdits } from '@/lib/services/bluesky/postEdit'
import { pruneOldBlueskyPosts } from '@/lib/services/bluesky/prune'
import { sweepBlueskyReplyWrites } from '@/lib/services/bluesky/replyWrite'
import {
  pruneDeletedPdsRepos,
  pruneEmptyPdsSpaceCopies,
  pruneExpiredPdsEvents,
  pruneExpiredPdsOAuth,
  pruneExpiredPdsSessions,
  pruneExpiredPdsSpaceOps,
  pruneExpiredPdsSpaceSharing,
  pruneStagedPdsBlobs
} from '@/lib/services/pds/retention'
import { requeueLostPdsSpaceNotices } from '@/lib/services/pds/spaces/noticeQueue'
import { getQueue } from '@/lib/services/queue'
import { purgeExpiredQueueJobs } from '@/lib/services/queue/retention'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

const EXPIRED_REMOTE_SIGNATURE_SCHEME_BATCHES_PER_SWEEP = 10

// How often a long-running server looks for scheduled deletions that came due
// without a job (see `sweepScheduledActorDeletions`), and how long after startup
// the first look happens.
export const ACTOR_DELETION_SWEEP_INTERVAL_MS = 10 * 60 * 1000
const ACTOR_DELETION_SWEEP_FIRST_DELAY_MS = 60 * 1000

// Behind a real queue every scheduled deletion has its own delayed job, so the
// sweep only picks up deletions that are overdue by more than this: a job still
// in flight is not published a second time.
const QUEUED_JOB_GRACE_MS = 5 * 60 * 1000

/**
 * Hand a scheduled actor deletion to the queue.
 *
 * An immediate deletion (`scheduledAt` null) is published now. A delayed one is
 * published with `delaySeconds` so a real queue (database, QStash, Cloud Tasks)
 * fires it when it comes due. The in-process queue has no scheduler and drops
 * delayed messages, so nothing is published for it: the sweep started in
 * `instrumentation.ts` picks the actor up once `deletionScheduledAt` passes.
 * `scheduledAt` rides along in the job data so `deleteActorJob` can discard a job
 * made obsolete by a cancel followed by a new schedule.
 */
export const publishActorDeletion = async ({
  actorId,
  scheduledAt
}: {
  actorId: string
  scheduledAt: Date | null
}): Promise<void> => {
  const queue = getQueue()
  if (!scheduledAt) {
    await queue.publish({
      id: `delete-actor-${actorId}-${Date.now()}`,
      name: DELETE_ACTOR_JOB_NAME,
      data: { actorId }
    })
    return
  }

  if (queue.runsInline) {
    logger.info({
      message:
        'Actor deletion left for the periodic sweep: the in-process queue cannot delay a job',
      actorId,
      scheduledAt: scheduledAt.toISOString()
    })
    return
  }

  try {
    await queue.publish({
      id: `delete-actor-${actorId}-${scheduledAt.getTime()}`,
      name: DELETE_ACTOR_JOB_NAME,
      data: { actorId, scheduledAt: scheduledAt.getTime() },
      delaySeconds: Math.max(
        1,
        Math.ceil((scheduledAt.getTime() - Date.now()) / 1000)
      )
    })
  } catch (error) {
    // The deletion is already recorded as scheduled; the sweep covers a job
    // the queue refused (for instance a delay beyond its plan's maximum).
    logger.error({
      message:
        'Failed to queue delayed actor deletion; the sweep will retry it',
      actorId,
      scheduledAt: scheduledAt.toISOString(),
      err: toLoggableError(error)
    })
  }
}

/**
 * Publish a `DeleteActorJob` for every actor whose scheduled deletion has come
 * due, or whose deletion stopped half-way and is free to be taken over. This is the only thing that carries a delayed deletion out under the
 * in-process queue, and under a real queue it is the safety net for a delayed
 * job that was lost or never accepted. Returns how many jobs it published.
 */
export const sweepScheduledActorDeletions = async (
  database: Database,
  now: Date = new Date()
): Promise<number> => {
  const queue = getQueue()
  const dueBefore = new Date(
    now.getTime() - (queue.runsInline ? 0 : QUEUED_JOB_GRACE_MS)
  )
  const dueActors = await database.getActorsScheduledForDeletion({
    beforeDate: dueBefore
  })

  let published = 0
  for (const actor of dueActors) {
    try {
      await queue.publish({
        id: `delete-actor-${actor.id}-${now.getTime()}`,
        name: DELETE_ACTOR_JOB_NAME,
        data: { actorId: actor.id }
      })
      published++
    } catch (error) {
      logger.error({
        message: 'Failed to publish delete actor job from the sweep',
        actorId: actor.id,
        err: toLoggableError(error)
      })
    }
  }
  return published
}

/**
 * One pass of every periodic clean-up the actor deletion sweep runs: due
 * scheduled deletions, expired idempotency keys, queued Bluesky replies that
 * have not moved, signature schemes and account
 * archives, stuck archive exports and imports, the PDS retention prunes,
 * accounts whose plan is no longer paid, queue jobs past the queue retention,
 * and old Bluesky posts nothing here uses.
 * Each step is logged and skipped on its own failure, so one failing step
 * never stops the rest. Run by `startActorDeletionSweep` on a timer, or by the
 * maintenance sweep job when an outside scheduler drives it.
 */
export const runActorDeletionSweepSteps = async (
  database: Database
): Promise<void> => {
  try {
    const published = await sweepScheduledActorDeletions(database)
    if (published > 0) {
      logger.info({
        message: 'Published delete actor jobs for due scheduled deletions',
        count: published
      })
    }
  } catch (error) {
    logger.error({
      message: 'Scheduled actor deletion sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    const purgedKeys = await database.deleteExpiredIdempotencyKeys()
    if (purgedKeys > 0) {
      logger.info({
        message: 'Purged expired idempotency keys',
        count: purgedKeys
      })
    }
  } catch (error) {
    logger.error({
      message: 'Expired idempotency key sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    await sweepBlueskyReplyWrites(database)
  } catch (error) {
    logger.error({
      message: 'Bluesky reply write sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    await sweepBlueskyPostEdits(database)
  } catch (error) {
    logger.error({
      message: 'Bluesky post edit sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    // Bounded batches per tick: a backlog drains over a few ticks without
    // one long delete.
    let purgedSchemes = 0
    for (
      let batch = 0;
      batch < EXPIRED_REMOTE_SIGNATURE_SCHEME_BATCHES_PER_SWEEP;
      batch++
    ) {
      const purged = await database.deleteExpiredRemoteSignatureSchemes({
        limit: DEFAULT_EXPIRED_REMOTE_SIGNATURE_SCHEMES_PRUNE_LIMIT
      })
      purgedSchemes += purged
      if (purged < DEFAULT_EXPIRED_REMOTE_SIGNATURE_SCHEMES_PRUNE_LIMIT) break
    }
    if (purgedSchemes > 0) {
      logger.info({
        message: 'Purged expired remote signature schemes',
        count: purgedSchemes
      })
    }
  } catch (error) {
    logger.error({
      message: 'Expired remote signature scheme sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    const expired = await sweepExpiredAccountArchives(database)
    if (expired > 0) {
      logger.info({
        message: 'Expired account archives',
        count: expired
      })
    }
  } catch (error) {
    logger.error({
      message: 'Expired account archive sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    const reaped = await sweepStuckAccountArchives(database)
    if (reaped > 0) {
      logger.info({
        message: 'Reaped stuck account archive exports',
        count: reaped
      })
    }
  } catch (error) {
    logger.error({
      message: 'Stuck account archive sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    await sweepStuckAccountImports(
      database,
      Date.now(),
      (message) => getQueue().publish(message),
      getQueue().runsInline
    )
  } catch (error) {
    logger.error({
      message: 'Stuck account import sweep failed',
      err: toLoggableError(error)
    })
  }
  if (getPdsConfig() !== null) {
    try {
      const prunedPdsEvents = await pruneExpiredPdsEvents(database)
      if (prunedPdsEvents > 0) {
        logger.info({
          message: 'Pruned expired PDS events',
          count: prunedPdsEvents
        })
      }
    } catch (error) {
      logger.error({
        message: 'Expired PDS event sweep failed',
        err: toLoggableError(error)
      })
    }
    try {
      const prunedSpaceOps = await pruneExpiredPdsSpaceOps(database)
      if (prunedSpaceOps > 0) {
        logger.info({
          message: 'Pruned expired PDS space ops',
          count: prunedSpaceOps
        })
      }
    } catch (error) {
      logger.error({
        message: 'Expired PDS space op sweep failed',
        err: toLoggableError(error)
      })
    }
    try {
      const prunedSpaceCopies = await pruneEmptyPdsSpaceCopies(database)
      if (prunedSpaceCopies > 0) {
        logger.info({
          message: 'Pruned empty copies of PDS spaces',
          count: prunedSpaceCopies
        })
      }
    } catch (error) {
      logger.error({
        message: 'Empty PDS space copy sweep failed',
        err: toLoggableError(error)
      })
    }
    try {
      const prunedSpaceSharing = await pruneExpiredPdsSpaceSharing(database)
      if (prunedSpaceSharing > 0) {
        logger.info({
          message:
            'Pruned expired PDS space credential revocations and registrations',
          count: prunedSpaceSharing
        })
      }
    } catch (error) {
      logger.error({
        message:
          'Expired PDS space credential revocation and registration sweep failed',
        err: toLoggableError(error)
      })
    }
    try {
      const requeuedNotices = await requeueLostPdsSpaceNotices(database)
      if (requeuedNotices > 0) {
        logger.info({
          message: 'Queued lost PDS space notices again',
          count: requeuedNotices
        })
      }
    } catch (error) {
      logger.error({
        message: 'Lost PDS space notice sweep failed',
        err: toLoggableError(error)
      })
    }
    try {
      const prunedPdsRepos = await pruneDeletedPdsRepos(database)
      if (prunedPdsRepos > 0) {
        logger.info({
          message: 'Pruned expired PDS tombstones',
          count: prunedPdsRepos
        })
      }
    } catch (error) {
      logger.error({
        message: 'Expired PDS tombstone sweep failed',
        err: toLoggableError(error)
      })
    }
    try {
      const prunedPdsBlobs = await pruneStagedPdsBlobs(database)
      if (prunedPdsBlobs > 0) {
        logger.info({
          message: 'Pruned unused PDS blob uploads',
          count: prunedPdsBlobs
        })
      }
    } catch (error) {
      logger.error({
        message: 'Unused PDS blob upload sweep failed',
        err: toLoggableError(error)
      })
    }
    try {
      const prunedPdsSessions = await pruneExpiredPdsSessions(database)
      if (prunedPdsSessions > 0) {
        logger.info({
          message: 'Pruned expired PDS app sessions',
          count: prunedPdsSessions
        })
      }
    } catch (error) {
      logger.error({
        message: 'Expired PDS app session sweep failed',
        err: toLoggableError(error)
      })
    }
    try {
      const prunedPdsOAuth = await pruneExpiredPdsOAuth(database)
      if (prunedPdsOAuth > 0) {
        logger.info({
          message: 'Pruned expired PDS OAuth requests and sessions',
          count: prunedPdsOAuth
        })
      }
    } catch (error) {
      logger.error({
        message: 'Expired PDS OAuth sweep failed',
        err: toLoggableError(error)
      })
    }
  }
  try {
    await sweepLapsedPlans(database)
  } catch (error) {
    logger.error({
      message: 'Lapsed plan sweep failed',
      err: toLoggableError(error)
    })
  }
  try {
    await purgeExpiredQueueJobs(database)
  } catch (error) {
    logger.error({
      message: 'Queue retention sweep failed',
      err: toLoggableError(error)
    })
  }
  // Last: one pass can walk many threads, and the steps above should not
  // wait on it.
  try {
    await pruneOldBlueskyPosts(database)
  } catch (error) {
    logger.error({
      message: 'Old Bluesky post prune failed',
      err: toLoggableError(error)
    })
  }
}

/**
 * Run `sweepScheduledActorDeletions` for the life of the process. Ticks never
 * overlap (each schedules the next only after it finishes), a failing tick is
 * logged and retried on the next one, and the timer does not keep the process
 * alive.
 */
export const startActorDeletionSweep = (
  database: Database,
  {
    intervalMs = ACTOR_DELETION_SWEEP_INTERVAL_MS
  }: { intervalMs?: number } = {}
): { stop: () => void } => {
  let stopped = false
  let timer: NodeJS.Timeout | null = null

  const schedule = (delayMs: number) => {
    if (stopped) return
    timer = setTimeout(tick, delayMs)
    timer.unref()
  }

  const tick = async () => {
    await runActorDeletionSweepSteps(database)
    schedule(intervalMs)
  }

  schedule(Math.min(intervalMs, ACTOR_DELETION_SWEEP_FIRST_DELAY_MS))
  return {
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }
}
