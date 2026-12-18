import { getConfig } from '@/lib/config'
import type { Database } from '@/lib/database/types'
import { purgeExpiredQueueJobs } from '@/lib/services/queue/retention'
import { withQueueRuntime } from '@/lib/testing/withQueueRuntime'

vi.mock('@/lib/config')

describe('purgeExpiredQueueJobs', () => {
  const day = 24 * 60 * 60 * 1000
  const now = Date.UTC(2026, 11, 7)

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const makeDatabase = () => ({
    purgeDeadLetterJobs: vi.fn().mockResolvedValue(0),
    purgeStaleQueueJobs: vi.fn().mockResolvedValue(0)
  })

  it('purges both tables at the default 15-day retention', async () => {
    const database = makeDatabase()

    await purgeExpiredQueueJobs(database as unknown as Database, now)

    const olderThan = new Date(now - 15 * day)
    expect(database.purgeDeadLetterJobs).toHaveBeenCalledWith({
      olderThan,
      limit: 500
    })
    expect(database.purgeStaleQueueJobs).toHaveBeenCalledWith({
      olderThan,
      limit: 500,
      failedOnly: false
    })
  })

  it('keeps pending and processing rows under the database queue', async () => {
    const config = getConfig()
    vi.mocked(getConfig).mockReturnValueOnce({
      ...config,
      queue: { type: 'database', pollIntervalMs: 1000 }
    } as ReturnType<typeof getConfig>)
    const database = makeDatabase()

    await purgeExpiredQueueJobs(database as unknown as Database, now)

    expect(database.purgeStaleQueueJobs).toHaveBeenCalledWith({
      olderThan: new Date(now - 15 * day),
      limit: 500,
      failedOnly: true
    })
  })

  it('keeps pending rows under the default database queue (no queue configured)', async () => {
    const config = getConfig()
    vi.mocked(getConfig).mockReturnValueOnce({
      ...config,
      queue: undefined
    } as ReturnType<typeof getConfig>)
    const database = makeDatabase()

    await withQueueRuntime({ vercel: false }, () =>
      purgeExpiredQueueJobs(database as unknown as Database, now)
    )

    expect(database.purgeStaleQueueJobs).toHaveBeenCalledWith({
      olderThan: new Date(now - 15 * day),
      limit: 500,
      failedOnly: true
    })
  })

  it('uses ACTIVITIES_QUEUE_RETENTION_DAYS', async () => {
    vi.stubEnv('ACTIVITIES_QUEUE_RETENTION_DAYS', '3')
    const database = makeDatabase()

    await purgeExpiredQueueJobs(database as unknown as Database, now)

    expect(database.purgeDeadLetterJobs).toHaveBeenCalledWith({
      olderThan: new Date(now - 3 * day),
      limit: 500
    })
  })

  it('drains full batches, and one failing table does not stop the other', async () => {
    const database = makeDatabase()
    database.purgeDeadLetterJobs.mockRejectedValue(new Error('locked'))
    database.purgeStaleQueueJobs
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(12)

    await purgeExpiredQueueJobs(database as unknown as Database, now)

    expect(database.purgeStaleQueueJobs).toHaveBeenCalledTimes(2)
  })
})
