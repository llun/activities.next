import { register } from '@/instrumentation'
import { getConfig, getMaintenanceConfig } from '@/lib/config'
import { getDatabase, getKysely } from '@/lib/database'
import { warnAboutPendingMigrations } from '@/lib/database/migrate/startupCheck'
import { startActorDeletionSweep } from '@/lib/services/actors/actorDeletion'
import { startBlueskySyncSweep } from '@/lib/services/bluesky/syncSweep'
import { startServedDomainRefresher } from '@/lib/services/domains/servedDomainSnapshot'
import { rejectMastodonStreamingUpgrades } from '@/lib/services/mastodon/streamingUpgrade'
import { startDatabaseQueueRunner } from '@/lib/services/queue/databaseRunner'
import { withQueueRuntime } from '@/lib/testing/withQueueRuntime'
import { logger } from '@/lib/utils/logger'

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(),
  getMaintenanceConfig: vi.fn()
}))

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(),
  getKysely: vi.fn()
}))

vi.mock('@/lib/database/migrate/startupCheck', () => ({
  warnAboutPendingMigrations: vi.fn()
}))

vi.mock('@/lib/services/actors/actorDeletion', () => ({
  startActorDeletionSweep: vi.fn()
}))

vi.mock('@/lib/services/bluesky/syncSweep', () => ({
  startBlueskySyncSweep: vi.fn()
}))

vi.mock('@/lib/services/domains/servedDomainSnapshot', () => ({
  startServedDomainRefresher: vi.fn()
}))

vi.mock('@/lib/services/mastodon/streamingUpgrade', () => ({
  rejectMastodonStreamingUpgrades: vi.fn()
}))

vi.mock('@/lib/services/queue/databaseRunner', () => ({
  startDatabaseQueueRunner: vi.fn()
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }
}))

const mockGetConfig = vi.mocked(getConfig)
const mockGetDatabase = vi.mocked(getDatabase)
const database = { id: 'database' } as unknown as ReturnType<typeof getDatabase>
const db = { id: 'kysely' } as unknown as ReturnType<typeof getKysely>
const databaseConfig = { client: 'better-sqlite3' }

describe('register', () => {
  const originalRuntime = process.env.NEXT_RUNTIME

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.NEXT_RUNTIME = 'nodejs'
    mockGetDatabase.mockReturnValue(database)
    vi.mocked(getKysely).mockReturnValue(db)
    vi.mocked(getMaintenanceConfig).mockReturnValue({
      schedule: 'internal',
      queueRetentionDays: 15
    })
  })

  afterAll(() => {
    if (originalRuntime === undefined) {
      delete process.env.NEXT_RUNTIME
    } else {
      process.env.NEXT_RUNTIME = originalRuntime
    }
  })

  it('starts the database queue runner when no queue is configured', async () => {
    mockGetConfig.mockReturnValue({} as ReturnType<typeof getConfig>)

    await withQueueRuntime({ vercel: false }, () => register())

    expect(startDatabaseQueueRunner).toHaveBeenCalledWith(database, {
      pollIntervalMs: 1000
    })
    expect(startActorDeletionSweep).toHaveBeenCalledWith(database)
  })

  // A split pds-server.js's database role cannot read queue_jobs (docs/setup.md).
  it('starts no queue runner when ACTIVITIES_QUEUE_DATABASE_RUNNER is off', async () => {
    mockGetConfig.mockReturnValue({} as ReturnType<typeof getConfig>)
    vi.stubEnv('ACTIVITIES_QUEUE_DATABASE_RUNNER', 'off')
    try {
      await withQueueRuntime({ vercel: false }, () => register())
    } finally {
      vi.unstubAllEnvs()
    }

    expect(startDatabaseQueueRunner).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('Database queue runner is off')
      })
    )
    expect(startServedDomainRefresher).toHaveBeenCalledWith(database, {
      interval: true
    })
  })

  // Vercel with no queue configured keeps running jobs inline.
  it('starts no queue runner on Vercel when no queue is configured', async () => {
    mockGetConfig.mockReturnValue({} as ReturnType<typeof getConfig>)

    await withQueueRuntime({ vercel: true }, () => register())

    expect(startDatabaseQueueRunner).not.toHaveBeenCalled()
    expect(startActorDeletionSweep).toHaveBeenCalledWith(database)
  })

  it('starts the actor deletion sweep under the in-process queue', async () => {
    // The sweep is the only thing that carries out a delayed actor deletion
    // under the in-process queue (tests, or Vercel with no queue configured).
    mockGetConfig.mockReturnValue({} as ReturnType<typeof getConfig>)

    await register()

    expect(startActorDeletionSweep).toHaveBeenCalledWith(database)
    expect(startBlueskySyncSweep).toHaveBeenCalledWith(database)
    expect(startDatabaseQueueRunner).not.toHaveBeenCalled()
  })

  it('starts both the database queue runner and the sweep for the database queue', async () => {
    mockGetConfig.mockReturnValue({
      queue: { type: 'database', pollIntervalMs: 1234 }
    } as ReturnType<typeof getConfig>)

    await register()

    expect(startDatabaseQueueRunner).toHaveBeenCalledWith(database, {
      pollIntervalMs: 1234
    })
    expect(startActorDeletionSweep).toHaveBeenCalledWith(database)
  })

  // Without it the process never trusts a domain added in Admin › Served domains.
  it('starts the served-domain refresher on the database', async () => {
    mockGetConfig.mockReturnValue({} as ReturnType<typeof getConfig>)

    await register()

    expect(startServedDomainRefresher).toHaveBeenCalledWith(database, {
      interval: true
    })
  })

  // Cloud Run freezes the CPU between requests, so the timers time out there;
  // Cloud Scheduler publishes RunMaintenanceSweepJob instead.
  it('starts no sweep timer when an outside scheduler drives maintenance', async () => {
    mockGetConfig.mockReturnValue({
      queue: { type: 'cloudtasks' }
    } as unknown as ReturnType<typeof getConfig>)
    vi.mocked(getMaintenanceConfig).mockReturnValue({
      schedule: 'external',
      queueRetentionDays: 15
    })

    await register()

    expect(startActorDeletionSweep).not.toHaveBeenCalled()
    expect(startBlueskySyncSweep).not.toHaveBeenCalled()
    expect(startServedDomainRefresher).toHaveBeenCalledWith(database, {
      interval: false
    })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  // The database and in-process queues have no endpoint a scheduler can post
  // to, so `external` there would run no sweep at all.
  it.each([
    { description: 'the in-process queue', queue: undefined },
    { description: 'the database queue', queue: { type: 'database' } }
  ])(
    'warns when an outside scheduler is set with $description',
    async ({ queue }) => {
      mockGetConfig.mockReturnValue({ queue } as unknown as ReturnType<
        typeof getConfig
      >)
      vi.mocked(getMaintenanceConfig).mockReturnValue({
        schedule: 'external',
        queueRetentionDays: 15
      })

      await register()

      expect(logger.warn).toHaveBeenCalledWith({
        message: expect.stringContaining('no maintenance sweep will run')
      })
    }
  )

  // The runner switch only concerns the database queue, so it must not hide the
  // warning for the in-process one.
  it('still warns with the in-process queue when the database queue runner is off', async () => {
    mockGetConfig.mockReturnValue({} as ReturnType<typeof getConfig>)
    vi.mocked(getMaintenanceConfig).mockReturnValue({
      schedule: 'external',
      queueRetentionDays: 15
    })
    vi.stubEnv('ACTIVITIES_QUEUE_DATABASE_RUNNER', 'off')
    try {
      await register()
    } finally {
      vi.unstubAllEnvs()
    }

    expect(logger.warn).toHaveBeenCalledWith({
      message: expect.stringContaining('no maintenance sweep will run')
    })
  })

  // A split pds-server.js turns its runner off and leaves every sweep to the
  // web app, so `external` there is the intended setup, not a mistake.
  it('does not warn about an outside scheduler when the database queue runner is off', async () => {
    mockGetConfig.mockReturnValue({
      queue: { type: 'database' }
    } as unknown as ReturnType<typeof getConfig>)
    vi.mocked(getMaintenanceConfig).mockReturnValue({
      schedule: 'external',
      queueRetentionDays: 15
    })
    vi.stubEnv('ACTIVITIES_QUEUE_DATABASE_RUNNER', 'off')
    try {
      await register()
    } finally {
      vi.unstubAllEnvs()
    }

    expect(logger.warn).not.toHaveBeenCalled()
    expect(startActorDeletionSweep).not.toHaveBeenCalled()
    expect(startBlueskySyncSweep).not.toHaveBeenCalled()
    expect(startDatabaseQueueRunner).not.toHaveBeenCalled()
  })

  it.each([
    { description: 'with a database', current: database },
    { description: 'without a database', current: null }
  ])(
    'answers streaming WebSocket upgrades $description',
    async ({ current }) => {
      mockGetConfig.mockReturnValue({} as ReturnType<typeof getConfig>)
      mockGetDatabase.mockReturnValue(current)

      await register()

      expect(rejectMastodonStreamingUpgrades).toHaveBeenCalledTimes(1)
    }
  )

  it('checks the database for pending migrations without waiting for it', async () => {
    mockGetConfig.mockReturnValue({
      database: databaseConfig
    } as unknown as ReturnType<typeof getConfig>)
    // A check that never settles must not hold up the start.
    vi.mocked(warnAboutPendingMigrations).mockReturnValue(new Promise(() => {}))

    await register()

    expect(warnAboutPendingMigrations).toHaveBeenCalledWith({
      db,
      config: databaseConfig
    })
    expect(startActorDeletionSweep).toHaveBeenCalledWith(database)
  })

  it('starts nothing without a database', async () => {
    mockGetConfig.mockReturnValue({
      queue: { type: 'database', pollIntervalMs: 1234 }
    } as ReturnType<typeof getConfig>)
    mockGetDatabase.mockReturnValue(null)

    await register()

    expect(startDatabaseQueueRunner).not.toHaveBeenCalled()
    expect(startActorDeletionSweep).not.toHaveBeenCalled()
    expect(startBlueskySyncSweep).not.toHaveBeenCalled()
    expect(warnAboutPendingMigrations).not.toHaveBeenCalled()
    expect(startServedDomainRefresher).not.toHaveBeenCalled()
  })

  it('starts nothing outside the Node.js runtime', async () => {
    process.env.NEXT_RUNTIME = 'edge'
    mockGetConfig.mockReturnValue({} as ReturnType<typeof getConfig>)

    await register()

    expect(startActorDeletionSweep).not.toHaveBeenCalled()
    expect(rejectMastodonStreamingUpgrades).not.toHaveBeenCalled()
  })
})
