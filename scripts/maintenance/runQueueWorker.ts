#!/usr/bin/env -S node scripts/run.cjs
import { loadEnvConfig } from '@next/env'

import { getConfig } from '@/lib/config'
import { getEffectiveQueueConfig } from '@/lib/config/queue'
import { getDatabase, getKysely } from '@/lib/database'
import { startServedDomainRefresher } from '@/lib/services/domains/servedDomainSnapshot'
import { startDatabaseQueueRunner } from '@/lib/services/queue/databaseRunner'
import { createStaticJobHandle } from '@/lib/services/queue/staticJobHandle'
import { startSemanticSearch } from '@/lib/services/search/semantic/startup'

import { createQueueWorkerShutdown } from './runQueueWorkerLifecycle'

const projectDir = process.cwd()
loadEnvConfig(projectDir, process.env.NODE_ENV === 'development')

async function runQueueWorker() {
  const database = getDatabase()
  if (!database) {
    console.error('runQueueWorker: database is not available')
    process.exit(1)
  }

  const queue = getEffectiveQueueConfig(getConfig().queue)
  const pollIntervalMs =
    queue?.type === 'database' ? (queue.pollIntervalMs ?? 1000) : 1000

  console.log(
    `Starting database queue worker (poll interval: ${pollIntervalMs}ms)...`
  )

  // Jobs decide what is local (forwarding, relays, reactions) from the served
  // domains, which include the active Admin › Served domains rows.
  startServedDomainRefresher(database)
  // Jobs write search documents too (remote posts, edits, scheduled posts,
  // actor updates), so the semantic search hook must listen here as well.
  void startSemanticSearch(getKysely)
  const runner = startDatabaseQueueRunner(database, {
    pollIntervalMs,
    handleJob: createStaticJobHandle('database')
  })

  const shutdownQueueWorker = createQueueWorkerShutdown({
    runner,
    database
  })
  let shutdownExitPromise: Promise<void> | undefined
  const shutdown = (signal: string) => {
    if (shutdownExitPromise) {
      return shutdownExitPromise
    }

    console.log(`Received ${signal}. Shutting down queue worker gracefully...`)

    shutdownExitPromise = shutdownQueueWorker()
      .then((result) => {
        if (result.succeeded) {
          console.log('Queue worker drained and database closed successfully.')
          process.exit(0)
          return
        }

        for (const failure of result.failures) {
          console.error(
            `Error while shutting down queue worker (${failure.stage}):`,
            failure.error
          )
        }
        process.exit(1)
      })
      .catch((error) => {
        console.error('Unexpected queue worker shutdown error:', error)
        process.exit(1)
      })

    return shutdownExitPromise
  }

  process.on('SIGINT', () => {
    void shutdown('SIGINT')
  })
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM')
  })
}

runQueueWorker().catch((error) => {
  console.error('Fatal error running queue worker:', error)
  process.exit(1)
})
