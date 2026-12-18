import { FederationPolicyUnavailableError } from '@/lib/services/federation/policyUnavailable'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { defaultJobHandle } from './base'
import { JobMessage, Queue } from './type'

export class NoQueue implements Queue {
  // NoQueue runs the handler inline inside `publish`, so awaiting it blocks.
  readonly runsInline = true
  readonly dropsDelayedJobs = true

  async publish(message: JobMessage) {
    // NoQueue runs jobs in-process and has no scheduler, so it cannot honor a
    // delay. A delayed message (e.g. the scheduled-status publish job) is
    // dropped rather than run immediately: running it now would either publish
    // ahead of time or, because the publish job re-enqueues itself while still
    // early, recurse forever. Scheduled statuses therefore do not auto-fire
    // under NoQueue, which is why it is used only by tests and, with no queue
    // configured, on Vercel (getEffectiveQueueConfig, lib/config/queue.ts).
    if (message.delaySeconds && message.delaySeconds > 0) {
      logger.warn(
        { name: message.name, delaySeconds: message.delaySeconds },
        'NoQueue: dropping delayed message; scheduled jobs do not auto-fire without a real queue'
      )
      return
    }
    try {
      await this.handle(message)
    } catch (error) {
      // NoQueue retries nothing, so an undecidable federation policy inside an
      // inline job has no retry to reach; surfacing it would fail the request
      // that published the job after its own work committed (a saved edit
      // answering 400). Logged, as any job NoQueue cannot retry.
      if (!(error instanceof FederationPolicyUnavailableError)) throw error
      logger.warn(
        {
          name: message.name,
          messageId: message.id,
          err: toLoggableError(error)
        },
        'NoQueue: skipped a job whose federation policy could not be read'
      )
    }
  }

  async handle(message: JobMessage) {
    return defaultJobHandle('noqueue')(message)
  }
}
