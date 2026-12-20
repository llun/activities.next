import fs from 'fs'
import path from 'path'

import { withQueueRuntime } from '@/lib/testing/withQueueRuntime'
import { logger } from '@/lib/utils/logger'

import {
  DEFAULT_QUEUE_CONFIG,
  DatabaseQueueConfig,
  QStashConfig,
  QueueConfig,
  getEffectiveQueueConfig,
  getQueueConfig,
  isDatabaseQueueRunnerEnabled,
  resetQueueConfigWarningForTests
} from './queue'

const databaseMock = vi.fn()
vi.mock('@/lib/database', () => {
  databaseMock()
  return {
    getDatabase: vi.fn()
  }
})

const jobsMock = vi.fn()
vi.mock('@/lib/jobs', () => {
  jobsMock()
  return {
    JOBS: {}
  }
})

const googleCloudTasksMock = vi.fn()
vi.mock('@google-cloud/tasks', () => {
  googleCloudTasksMock()
  return {}
})

const qstashMock = vi.fn()
vi.mock('@upstash/qstash', () => {
  qstashMock()
  return {}
})

describe('Queue config', () => {
  const originalEnv = process.env

  beforeEach(() => {
    process.env = { ...originalEnv }
  })

  afterAll(() => {
    process.env = originalEnv
  })

  describe('DatabaseQueueConfig schema', () => {
    it('accepts valid database queue config', () => {
      const parsed = DatabaseQueueConfig.safeParse({
        type: 'database',
        maxRetries: 5,
        pollIntervalMs: 2000
      })
      expect(parsed.success).toBe(true)
      if (parsed.success) {
        expect(parsed.data).toEqual({
          type: 'database',
          maxRetries: 5,
          pollIntervalMs: 2000
        })
      }
    })

    it('accepts database queue config with minimal options', () => {
      const parsed = DatabaseQueueConfig.safeParse({ type: 'database' })
      expect(parsed.success).toBe(true)
    })

    it('rejects non-positive maxRetries', () => {
      expect(
        DatabaseQueueConfig.safeParse({ type: 'database', maxRetries: 0 })
          .success
      ).toBe(false)
      expect(
        DatabaseQueueConfig.safeParse({ type: 'database', maxRetries: -1 })
          .success
      ).toBe(false)
    })

    it('rejects non-positive pollIntervalMs', () => {
      expect(
        DatabaseQueueConfig.safeParse({ type: 'database', pollIntervalMs: 0 })
          .success
      ).toBe(false)
      expect(
        DatabaseQueueConfig.safeParse({
          type: 'database',
          pollIntervalMs: -100
        }).success
      ).toBe(false)
    })

    it('rejects incorrect type discriminator', () => {
      expect(DatabaseQueueConfig.safeParse({ type: 'qstash' }).success).toBe(
        false
      )
    })
  })

  describe('QStashConfig schema', () => {
    it('accepts valid qstash queue config', () => {
      const parsed = QStashConfig.safeParse({
        type: 'qstash',
        url: 'https://qstash.example.com',
        token: 'test-token',
        currentSigningKey: 'current-key',
        nextSigningKey: 'next-key',
        maxRetries: 3
      })
      expect(parsed.success).toBe(true)
      if (parsed.success) {
        expect(parsed.data).toEqual({
          type: 'qstash',
          url: 'https://qstash.example.com',
          token: 'test-token',
          currentSigningKey: 'current-key',
          nextSigningKey: 'next-key',
          maxRetries: 3
        })
      }
    })

    it('accepts zero maxRetries because nonnegative is allowed', () => {
      const parsed = QStashConfig.safeParse({
        type: 'qstash',
        url: 'https://qstash.example.com',
        token: 'test-token',
        currentSigningKey: 'current-key',
        nextSigningKey: 'next-key',
        maxRetries: 0
      })
      expect(parsed.success).toBe(true)
    })

    it('rejects invalid URL', () => {
      const parsed = QStashConfig.safeParse({
        type: 'qstash',
        url: 'not-a-valid-url',
        token: 'test-token',
        currentSigningKey: 'current-key',
        nextSigningKey: 'next-key'
      })
      expect(parsed.success).toBe(false)
    })

    it('rejects negative maxRetries', () => {
      const parsed = QStashConfig.safeParse({
        type: 'qstash',
        url: 'https://qstash.example.com',
        token: 'test-token',
        currentSigningKey: 'current-key',
        nextSigningKey: 'next-key',
        maxRetries: -1
      })
      expect(parsed.success).toBe(false)
    })

    it('rejects missing required signing keys', () => {
      const parsed = QStashConfig.safeParse({
        type: 'qstash',
        url: 'https://qstash.example.com',
        token: 'test-token'
      })
      expect(parsed.success).toBe(false)
    })
  })

  describe('QueueConfig union schema', () => {
    it('validates each variant within the discriminated union', () => {
      const databaseParsed = QueueConfig.safeParse({
        type: 'database',
        maxRetries: 2
      })
      expect(databaseParsed.success).toBe(true)

      const qstashParsed = QueueConfig.safeParse({
        type: 'qstash',
        url: 'https://qstash.example.com',
        token: 'token',
        currentSigningKey: 'k1',
        nextSigningKey: 'k2'
      })
      expect(qstashParsed.success).toBe(true)

      const cloudtasksParsed = QueueConfig.safeParse({
        type: 'cloudtasks',
        url: 'https://example.com/api/v1/queue/cloudtasks',
        queue: 'tasks'
      })
      expect(cloudtasksParsed.success).toBe(true)

      const unknownParsed = QueueConfig.safeParse({
        type: 'unknown'
      })
      expect(unknownParsed.success).toBe(false)
    })
  })

  describe('isolated import regression', () => {
    it('does not load database, job registry, or optional queue SDKs on import', async () => {
      databaseMock.mockClear()
      jobsMock.mockClear()
      googleCloudTasksMock.mockClear()
      qstashMock.mockClear()

      vi.resetModules()
      await import('./queue')

      expect(databaseMock).not.toHaveBeenCalled()
      expect(jobsMock).not.toHaveBeenCalled()
      expect(googleCloudTasksMock).not.toHaveBeenCalled()
      expect(qstashMock).not.toHaveBeenCalled()
    })

    it('has no static dependency on database, jobs, queue services, or optional queue SDKs', () => {
      const source = fs.readFileSync(
        path.join(process.cwd(), 'lib/config/queue.ts'),
        'utf-8'
      )
      expect(source).not.toContain('@/lib/database')
      expect(source).not.toContain('@/lib/jobs')
      expect(source).not.toContain('@/lib/services/queue')
      expect(source).not.toContain('@google-cloud/tasks')
      expect(source).not.toContain('@upstash/qstash')
    })
  })

  describe('getQueueConfig', () => {
    it('returns null when no queue env vars', () => {
      const config = getQueueConfig()
      expect(config).toBeNull()
    })

    it('returns null for unknown queue type and warns once', () => {
      resetQueueConfigWarningForTests()
      const warn = vi.spyOn(logger, 'warn')
      process.env.ACTIVITIES_QUEUE_TYPE = 'unknown'

      expect(getQueueConfig()).toBeNull()
      expect(getQueueConfig()).toBeNull()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining('Unknown ACTIVITIES_QUEUE_TYPE'),
          queueType: 'unknown'
        })
      )
      warn.mockRestore()
    })

    it('does not warn when no queue type is set', () => {
      resetQueueConfigWarningForTests()
      const warn = vi.spyOn(logger, 'warn')
      process.env.ACTIVITIES_QUEUE_URL = 'https://example.com/queue'

      expect(getQueueConfig()).toBeNull()
      expect(warn).not.toHaveBeenCalled()
      warn.mockRestore()
    })

    it('returns database config when queue type is database', () => {
      process.env.ACTIVITIES_QUEUE_TYPE = 'database'
      process.env.ACTIVITIES_QUEUE_DATABASE_MAX_RETRIES = '8'
      process.env.ACTIVITIES_QUEUE_DATABASE_POLL_INTERVAL_MS = '2500'

      const config = getQueueConfig()

      expect(config).not.toBeNull()
      expect(config?.queue.type).toBe('database')
      if (config?.queue.type === 'database') {
        expect(config.queue.maxRetries).toBe(8)
        expect(config.queue.pollIntervalMs).toBe(2500)
      }
    })

    it('uses defaults for database queue when specific env vars are omitted', () => {
      process.env.ACTIVITIES_QUEUE_TYPE = 'database'

      const config = getQueueConfig()

      expect(config).not.toBeNull()
      expect(config?.queue.type).toBe('database')
      if (config?.queue.type === 'database') {
        expect(config.queue.maxRetries).toBe(16)
        expect(config.queue.pollIntervalMs).toBe(1000)
      }
    })

    it('returns qstash config when queue type is qstash', () => {
      process.env.ACTIVITIES_QUEUE_TYPE = 'qstash'
      process.env.ACTIVITIES_QUEUE_URL = 'https://qstash.upstash.io'
      process.env.ACTIVITIES_QUEUE_TOKEN = 'test-token'
      process.env.ACTIVITIES_QUEUE_CURRENT_SIGNING_KEY = 'current-key'
      process.env.ACTIVITIES_QUEUE_NEXT_SIGNING_KEY = 'next-key'

      const config = getQueueConfig()

      expect(config).not.toBeNull()
      expect(config?.queue.type).toBe('qstash')
      if (config?.queue.type === 'qstash') {
        expect(config.queue.url).toBe('https://qstash.upstash.io')
        expect(config.queue.token).toBe('test-token')
      }
    })

    it('returns cloudtasks config when queue type is cloudtasks', () => {
      process.env.ACTIVITIES_QUEUE_TYPE = 'cloudtasks'
      process.env.ACTIVITIES_QUEUE_URL =
        'https://example.com/api/v1/queue/cloudtasks'
      process.env.ACTIVITIES_QUEUE_NAME = 'my-tasks-queue'
      process.env.ACTIVITIES_QUEUE_CLOUDTASKS_LOCATION = 'us-central1'
      process.env.ACTIVITIES_QUEUE_CLOUDTASKS_PROJECT_ID = 'my-custom-project'
      process.env.ACTIVITIES_QUEUE_CLOUDTASKS_SERVICE_ACCOUNT =
        'sa@example.iam.gserviceaccount.com'
      process.env.ACTIVITIES_QUEUE_CLOUDTASKS_AUDIENCE = 'https://example.com'
      process.env.ACTIVITIES_QUEUE_CLOUDTASKS_SECRET = 'secret123'
      process.env.ACTIVITIES_QUEUE_CLOUDTASKS_MAX_RETRIES = '3'

      const config = getQueueConfig()

      expect(config).not.toBeNull()
      expect(config?.queue.type).toBe('cloudtasks')
      if (config?.queue.type === 'cloudtasks') {
        expect(config.queue.url).toBe(
          'https://example.com/api/v1/queue/cloudtasks'
        )
        expect(config.queue.queue).toBe('my-tasks-queue')
        expect(config.queue.location).toBe('us-central1')
        expect(config.queue.project).toBe('my-custom-project')
        expect(config.queue.serviceAccount).toBe(
          'sa@example.iam.gserviceaccount.com'
        )
        expect(config.queue.audience).toBe('https://example.com')
        expect(config.queue.secret).toBe('secret123')
        expect(config.queue.maxRetries).toBe(3)
      }
    })

    it('uses defaults and FIREBASE_PROJECT_ID fallback for cloudtasks', () => {
      process.env.ACTIVITIES_QUEUE_TYPE = 'cloudtasks'
      process.env.FIREBASE_PROJECT_ID = 'firebase-project-fallback'

      const config = getQueueConfig()

      expect(config).not.toBeNull()
      expect(config?.queue.type).toBe('cloudtasks')
      if (config?.queue.type === 'cloudtasks') {
        expect(config.queue.location).toBe('europe-west1')
        expect(config.queue.project).toBe('firebase-project-fallback')
        expect(config.queue.maxRetries).toBe(5)
      }
    })
  })

  describe('getEffectiveQueueConfig', () => {
    it('defaults to the database queue with the env path defaults', () => {
      expect(DEFAULT_QUEUE_CONFIG).toEqual({
        type: 'database',
        maxRetries: 16,
        pollIntervalMs: 1000
      })
    })

    it('uses the database queue when no queue is configured', () => {
      expect(getQueueConfig()).toBeNull()
      withQueueRuntime({ vercel: false }, () => {
        expect(getEffectiveQueueConfig(getQueueConfig()?.queue)).toEqual(
          DEFAULT_QUEUE_CONFIG
        )
        expect(getEffectiveQueueConfig(undefined)).toEqual(DEFAULT_QUEUE_CONFIG)
      })
    })

    it('uses the database queue for an unknown queue type', () => {
      process.env.ACTIVITIES_QUEUE_TYPE = 'redis'
      const configured = getQueueConfig()?.queue

      withQueueRuntime({ vercel: false }, () => {
        expect(getEffectiveQueueConfig(configured)).toEqual(
          DEFAULT_QUEUE_CONFIG
        )
      })
    })

    it('keeps a configured queue', () => {
      const qstash = QueueConfig.parse({
        type: 'qstash',
        url: 'https://qstash.example.com',
        token: 'token',
        currentSigningKey: 'k1',
        nextSigningKey: 'k2'
      })

      expect(getEffectiveQueueConfig(qstash)).toBe(qstash)
      withQueueRuntime({ vercel: true }, () => {
        expect(getEffectiveQueueConfig(qstash)).toBe(qstash)
      })
    })

    it('runs jobs inline under tests when no queue is configured', () => {
      // Vitest sets both VITEST and NODE_ENV=test.
      expect(process.env.VITEST).toBeTruthy()
      expect(getEffectiveQueueConfig(undefined)).toBeNull()
      withQueueRuntime({ vercel: false }, () => {
        ;(process.env as Record<string, string>).NODE_ENV = 'test'
        expect(getEffectiveQueueConfig(undefined)).toBeNull()
      })
    })

    it('runs jobs inline on Vercel when no queue is configured', () => {
      withQueueRuntime({ vercel: true }, () => {
        expect(getEffectiveQueueConfig(undefined)).toBeNull()
      })
    })
  })

  describe('isDatabaseQueueRunnerEnabled', () => {
    it('is on unless ACTIVITIES_QUEUE_DATABASE_RUNNER turns it off', () => {
      delete process.env.ACTIVITIES_QUEUE_DATABASE_RUNNER
      expect(isDatabaseQueueRunnerEnabled()).toBe(true)
      for (const value of ['on', 'true', '1', '']) {
        process.env.ACTIVITIES_QUEUE_DATABASE_RUNNER = value
        expect(isDatabaseQueueRunnerEnabled()).toBe(true)
      }
      for (const value of ['off', ' OFF ', 'false', '0']) {
        process.env.ACTIVITIES_QUEUE_DATABASE_RUNNER = value
        expect(isDatabaseQueueRunnerEnabled()).toBe(false)
      }
    })

    it('leaves the default queue in place when it is the only queue setting', () => {
      process.env.ACTIVITIES_QUEUE_DATABASE_RUNNER = 'off'
      expect(getQueueConfig()).toBeNull()
    })
  })
})
