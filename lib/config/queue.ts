import { z } from 'zod'

import { logger } from '@/lib/utils/logger'

import { matcher } from './utils'

export const DatabaseQueueConfig = z.object({
  type: z.literal('database'),
  maxRetries: z.number().int().positive().optional(),
  pollIntervalMs: z.number().int().positive().optional()
})
export type DatabaseQueueConfig = z.infer<typeof DatabaseQueueConfig>

export const QStashConfig = z.object({
  type: z.literal('qstash'),
  url: z.string().url(),
  token: z.string(),
  currentSigningKey: z.string(),
  nextSigningKey: z.string(),
  maxRetries: z.number().int().nonnegative().optional()
})
export type QStashConfig = z.infer<typeof QStashConfig>

export const CloudTasksConfig = z.object({
  type: z.literal('cloudtasks'),
  url: z.string().optional(),
  queue: z.string().optional(),
  location: z.string().optional(),
  project: z.string().optional(),
  serviceAccount: z.string().optional(),
  audience: z.string().optional(),
  secret: z.string().optional(),
  maxRetries: z.number().int().positive().optional()
})
export type CloudTasksConfig = z.infer<typeof CloudTasksConfig>

export const QueueConfig = z.discriminatedUnion('type', [
  DatabaseQueueConfig,
  QStashConfig,
  CloudTasksConfig
])
export type QueueConfig = z.infer<typeof QueueConfig>

// The queue a server with no `ACTIVITIES_QUEUE_TYPE` runs: the database queue
// with the same defaults as `ACTIVITIES_QUEUE_TYPE=database`, drained by the
// in-process runner `instrumentation.ts` starts (see getEffectiveQueueConfig).
export const DEFAULT_QUEUE_CONFIG: DatabaseQueueConfig = {
  type: 'database',
  maxRetries: 16,
  pollIntervalMs: 1000
}

const isTestRuntime = () =>
  Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test'

// Vercel sets `VERCEL` in every build and function environment.
const isVercelRuntime = () => Boolean(process.env.VERCEL)

/**
 * The queue the server actually uses, from the configured one (`getConfig()
 * .queue`, which holds only what `ACTIVITIES_QUEUE_*` sets). `null` means the
 * in-process `NoQueue`: jobs run inline and delayed jobs are dropped.
 *
 * - A configured queue is always used.
 * - Under tests (Vitest, `NODE_ENV=test`) nothing configured keeps `NoQueue`,
 *   so tests run jobs inline as they always have.
 * - On Vercel nothing configured keeps `NoQueue` too (see below).
 * - Everywhere else nothing configured is the database queue
 *   (DEFAULT_QUEUE_CONFIG).
 *
 * getQueue(), instrumentation.ts (the runner start), the queue retention and
 * the admin System page all decide through this, so they agree.
 */
export const getEffectiveQueueConfig = (
  configured: QueueConfig | null | undefined
): QueueConfig | null => {
  if (configured) return configured
  if (isTestRuntime()) return null
  // Vercel with no queue configured keeps running jobs inline (the owner's
  // pick): a serverless function freezes between requests, so
  // an in-process database runner would barely run and jobs would stall in
  // queue_jobs. Keep running them inline there (the behaviour before the
  // database queue became the default); delayed jobs need QStash or Cloud
  // Tasks on such a host.
  if (isVercelRuntime()) return null
  return DEFAULT_QUEUE_CONFIG
}

// `ACTIVITIES_QUEUE_DATABASE_RUNNER=off` keeps this process from running the
// database queue's in-process runner: for a process whose database role cannot
// claim jobs, such as a split `node pds-server.js` (docs/setup.md), while the
// web app or a worker runs them. Anything else, or unset, leaves it on.
export const isDatabaseQueueRunnerEnabled = (): boolean =>
  !['off', 'false', '0'].includes(
    (process.env.ACTIVITIES_QUEUE_DATABASE_RUNNER ?? '').trim().toLowerCase()
  )

let didWarnAboutUnknownQueueType = false

const warnAboutUnknownQueueType = (type: string) => {
  if (didWarnAboutUnknownQueueType) return
  didWarnAboutUnknownQueueType = true
  logger.warn({
    message:
      'Unknown ACTIVITIES_QUEUE_TYPE; using the default queue (database, or in-process on Vercel). Valid values: database, qstash, cloudtasks.',
    queueType: type
  })
}

export const resetQueueConfigWarningForTests = () => {
  didWarnAboutUnknownQueueType = false
}

// The queue `ACTIVITIES_QUEUE_*` configures, or null when none is (no
// `ACTIVITIES_QUEUE_TYPE`, or an unknown one, which warns once). What runs when
// it is null is getEffectiveQueueConfig's choice.
export const getQueueConfig = (): { queue: QueueConfig } | null => {
  const hasEnvironmentQueue = matcher('ACTIVITIES_QUEUE_')
  if (!hasEnvironmentQueue) return null

  switch (process.env.ACTIVITIES_QUEUE_TYPE) {
    case 'database': {
      const maxRetriesStr = process.env.ACTIVITIES_QUEUE_DATABASE_MAX_RETRIES
      const pollIntervalMsStr =
        process.env.ACTIVITIES_QUEUE_DATABASE_POLL_INTERVAL_MS
      return {
        queue: {
          type: 'database',
          maxRetries: maxRetriesStr
            ? parseInt(maxRetriesStr, 10)
            : DEFAULT_QUEUE_CONFIG.maxRetries,
          pollIntervalMs: pollIntervalMsStr
            ? parseInt(pollIntervalMsStr, 10)
            : DEFAULT_QUEUE_CONFIG.pollIntervalMs
        }
      }
    }
    case 'qstash': {
      const maxRetriesStr = process.env.ACTIVITIES_QUEUE_QSTASH_MAX_RETRIES
      return {
        queue: {
          type: 'qstash',
          url: process.env.ACTIVITIES_QUEUE_URL as string,
          token: process.env.ACTIVITIES_QUEUE_TOKEN as string,
          currentSigningKey: process.env
            .ACTIVITIES_QUEUE_CURRENT_SIGNING_KEY as string,
          nextSigningKey: process.env
            .ACTIVITIES_QUEUE_NEXT_SIGNING_KEY as string,
          maxRetries: maxRetriesStr ? parseInt(maxRetriesStr, 10) : 3
        }
      }
    }
    case 'cloudtasks': {
      const maxRetriesStr = process.env.ACTIVITIES_QUEUE_CLOUDTASKS_MAX_RETRIES
      return {
        queue: {
          type: 'cloudtasks',
          url: process.env.ACTIVITIES_QUEUE_URL,
          queue: process.env.ACTIVITIES_QUEUE_NAME,
          location:
            process.env.ACTIVITIES_QUEUE_CLOUDTASKS_LOCATION || 'europe-west1',
          project:
            process.env.ACTIVITIES_QUEUE_CLOUDTASKS_PROJECT_ID ||
            process.env.FIREBASE_PROJECT_ID,
          serviceAccount:
            process.env.ACTIVITIES_QUEUE_CLOUDTASKS_SERVICE_ACCOUNT,
          audience: process.env.ACTIVITIES_QUEUE_CLOUDTASKS_AUDIENCE,
          secret: process.env.ACTIVITIES_QUEUE_CLOUDTASKS_SECRET,
          maxRetries: maxRetriesStr ? parseInt(maxRetriesStr, 10) : 5
        }
      }
    }
    default: {
      const type = process.env.ACTIVITIES_QUEUE_TYPE
      if (type) warnAboutUnknownQueueType(type)
      return null
    }
  }
}
