import { getConfig } from '@/lib/config'
import { DEFAULT_QUEUE_CONFIG } from '@/lib/config/queue'
import { withQueueRuntime } from '@/lib/testing/withQueueRuntime'

import { DatabaseQueue } from './database'
import { getQueue } from './index'
import { NoQueue } from './noqueue'

describe('queue index', () => {
  beforeEach(() => {
    getQueue.cache.clear?.()
  })

  afterEach(() => {
    getQueue.cache.clear?.()
  })

  describe('getQueue', () => {
    it('returns NoQueue under tests when no queue is configured', () => {
      const queue = getQueue()

      expect(queue).toBeInstanceOf(NoQueue)
    })

    it('returns the same instance on subsequent calls (memoized)', () => {
      const queue1 = getQueue()
      const queue2 = getQueue()

      expect(queue1).toBe(queue2)
    })

    it('returns the database queue outside tests when no queue is configured', () => {
      const queue = withQueueRuntime({ vercel: false }, () => getQueue())

      expect(queue).toBeInstanceOf(DatabaseQueue)
      expect(queue.runsInline).toBe(false)
      expect(queue.dropsDelayedJobs).toBe(false)
    })

    it('runs jobs inline on Vercel when no queue is configured', () => {
      const queue = withQueueRuntime({ vercel: true }, () => getQueue())

      expect(queue).toBeInstanceOf(NoQueue)
    })

    it('uses a configured database queue under tests', () => {
      vi.mocked(getConfig).mockReturnValueOnce({
        ...getConfig(),
        queue: DEFAULT_QUEUE_CONFIG
      })

      expect(getQueue()).toBeInstanceOf(DatabaseQueue)
    })
  })

  describe('forceInlineQueueForTooling', () => {
    it('makes getQueue return NoQueue even with a database queue', async () => {
      vi.resetModules()
      const queueModule = await import('./index')
      const { NoQueue: FreshNoQueue } = await import('./noqueue')
      const { DatabaseQueue: FreshDatabaseQueue } = await import('./database')
      const { getConfig: freshGetConfig } = await import('@/lib/config')
      vi.mocked(freshGetConfig).mockReturnValue({
        ...freshGetConfig(),
        queue: DEFAULT_QUEUE_CONFIG
      })

      expect(queueModule.getQueue()).toBeInstanceOf(FreshDatabaseQueue)
      queueModule.forceInlineQueueForTooling()
      expect(queueModule.getQueue()).toBeInstanceOf(FreshNoQueue)
    })
  })
})
