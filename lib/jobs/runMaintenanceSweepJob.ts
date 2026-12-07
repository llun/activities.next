import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { RUN_MAINTENANCE_SWEEP_JOB_NAME } from '@/lib/jobs/names'
import { runActorDeletionSweepSteps } from '@/lib/services/actors/actorDeletion'
import { publishBlueskyHomeSyncs } from '@/lib/services/bluesky/syncSweep'
import { JobHandle } from '@/lib/services/queue/type'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

// Published by an outside scheduler (Cloud Scheduler on Cloud Run) when
// ACTIVITIES_MAINTENANCE_SCHEDULE=external turns the in-process sweep timers
// off: one pass of everything those timers run. Every step logs and swallows
// its own failure, so the job never fails and is never retried; the next
// scheduled run is the retry.
export const runMaintenanceSweepJob: JobHandle = createJobHandle(
  RUN_MAINTENANCE_SWEEP_JOB_NAME,
  async (database) => {
    await runActorDeletionSweepSteps(database)
    try {
      await publishBlueskyHomeSyncs(database)
    } catch (error) {
      logger.error({
        message: 'Bluesky Home sync sweep failed',
        err: toLoggableError(error)
      })
    }
  }
)
