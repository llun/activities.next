import { SpanStatusCode, trace } from '@opentelemetry/api'
import { type Instrumentation } from 'next'

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Streaming WebSocket attempts get a 404 at once instead of hanging until
    // the host's request timeout (lib/services/mastodon/streamingUpgrade.ts).
    const { rejectMastodonStreamingUpgrades } =
      await import('@/lib/services/mastodon/streamingUpgrade')
    rejectMastodonStreamingUpgrades()
    const { getConfig, getMaintenanceConfig } = await import('@/lib/config')
    const { getEffectiveQueueConfig, isDatabaseQueueRunnerEnabled } =
      await import('@/lib/config/queue')
    const config = getConfig()
    // With no queue configured this is the database queue (null, inline, only
    // under tests or on Vercel); see lib/config/queue.ts.
    const queue = getEffectiveQueueConfig(config.queue)
    // `external`: an outside scheduler publishes RunMaintenanceSweepJob, and
    // no sweep runs on an in-process timer (docs/maintenance.md).
    const timersOn = getMaintenanceConfig().schedule === 'internal'
    if (
      !timersOn &&
      queue?.type !== 'cloudtasks' &&
      queue?.type !== 'qstash' &&
      // With its runner off this process runs no background work on purpose
      // (a split pds-server.js): another process runs the jobs and sweeps.
      !(queue?.type === 'database' && !isDatabaseQueueRunnerEnabled())
    ) {
      // The database and in-process queues have no endpoint a scheduler can
      // post the job to, so nothing would run the sweeps at all.
      const { logger } = await import('@/lib/utils/logger')
      logger.warn({
        message:
          'ACTIVITIES_MAINTENANCE_SCHEDULE=external needs a Cloud Tasks or QStash queue for a scheduler to publish RunMaintenanceSweepJob to; no maintenance sweep will run'
      })
    }
    const { getDatabase, getKysely } = await import('@/lib/database')
    const database = getDatabase()
    if (database) {
      // Host trust reads the active Admin › Served domains rows from an in-process
      // snapshot (synchronous callers cannot query); load it now and keep it
      // fresh. See lib/services/domains/servedDomainSnapshot.ts.
      const { startServedDomainRefresher } =
        await import('@/lib/services/domains/servedDomainSnapshot')
      startServedDomainRefresher(database, { interval: timersOn })
      // Logs pending migrations and does not wait for the check: the app
      // starts either way (docs/maintenance.md).
      const { warnAboutPendingMigrations } =
        await import('@/lib/database/migrate/startupCheck')
      void warnAboutPendingMigrations({
        db: getKysely(),
        config: config.database
      })
      if (queue?.type === 'database') {
        if (isDatabaseQueueRunnerEnabled()) {
          const { startDatabaseQueueRunner } =
            await import('@/lib/services/queue/databaseRunner')
          startDatabaseQueueRunner(database, {
            pollIntervalMs: queue.pollIntervalMs
          })
        } else {
          // ACTIVITIES_QUEUE_DATABASE_RUNNER=off: another process runs jobs.
          const { logger } = await import('@/lib/utils/logger')
          logger.info({
            message:
              'Database queue runner is off in this process (ACTIVITIES_QUEUE_DATABASE_RUNNER=off); jobs wait in queue_jobs for a process that runs them'
          })
        }
      }
      if (timersOn) {
        // Delayed actor deletions are carried out by a delayed job under a
        // real queue; this sweep is the only thing that does so under the
        // in-process one, and the safety net for a lost job under the others.
        const { startActorDeletionSweep } =
          await import('@/lib/services/actors/actorDeletion')
        startActorDeletionSweep(database)
        // Pulls each linked Bluesky account's Home timeline every five minutes.
        const { startBlueskySyncSweep } =
          await import('@/lib/services/bluesky/syncSweep')
        startBlueskySyncSweep(database)
      }
      // Optional semantic search: on only with an embeddings provider and
      // pgvector tables of the configured size; one info line either way.
      const { startSemanticSearch } =
        await import('@/lib/services/search/semantic/startup')
      void startSemanticSearch(getKysely)
    }
  }
}

export const onRequestError: Instrumentation.onRequestError = async (
  err,
  _request,
  _context
) => {
  const span = trace.getActiveSpan()
  if (span) {
    if (err instanceof Error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: err.message
      })
      span.recordException(err)
    } else {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: String(err)
      })
      span.recordException(String(err))
    }
  }
}
