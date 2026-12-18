import memoize from 'lodash/memoize'

import { getConfig } from '@/lib/config'
import { getEffectiveQueueConfig } from '@/lib/config/queue'

import { CloudTasksQueue } from './cloudtasks'
import { DatabaseQueue } from './database'
import { NoQueue } from './noqueue'
import { QStashQueue } from './qstash'

let inlineForTooling = false

export const getQueue = memoize(() => {
  if (inlineForTooling) return new NoQueue()
  // Null only under tests or on Vercel with no queue configured; a default
  // install gets the database queue (lib/config/queue.ts).
  const queueConfig = getEffectiveQueueConfig(getConfig().queue)
  switch (queueConfig?.type) {
    case 'database': {
      return new DatabaseQueue(queueConfig)
    }
    case 'qstash': {
      return new QStashQueue(queueConfig)
    }
    case 'cloudtasks': {
      return new CloudTasksQueue(queueConfig)
    }
    default: {
      return new NoQueue()
    }
  }
})

/**
 * Makes getQueue() return the in-process NoQueue for the rest of this process,
 * so every job runs inline in it. For local tooling only (the Web Vitals
 * fixture seeder, which must render route maps in its own process); there is
 * deliberately no setting that turns it on, and the server never calls it.
 */
export const forceInlineQueueForTooling = () => {
  inlineForTooling = true
  getQueue.cache.clear?.()
}
