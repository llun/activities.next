import type { Db } from '@/lib/database/kysely'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getQueueJobById } from '@/lib/database/testing/fixtures'
import { Database } from '@/lib/database/types'
import { DELIVER_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import { SalvageableDeliveryError } from '@/lib/services/federation/deliveryError'
import {
  processDueQueueJobs,
  startDatabaseQueueRunner
} from '@/lib/services/queue/databaseRunner'
import { JobMessage } from '@/lib/services/queue/type'

describe('databaseRunner', () => {
  let database: Database
  let db: Db

  beforeAll(async () => {
    const testDb = createTestDatabase({ backend: 'sqlite' })
    database = testDb.database
    db = testDb.db
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  afterEach(async () => {
    await db.deleteFrom('queue_jobs').execute()
    await db.deleteFrom('dead_letter_jobs').execute()
  })

  const sampleMessage: JobMessage = {
    id: 'test-runner-msg-1',
    name: 'deliverActivity',
    data: { hello: 'world' }
  }

  it('processes a due job successfully and marks it completed', async () => {
    await database.createQueueJob({
      id: 'job-success-1',
      name: 'deliverActivity',
      payload: sampleMessage,
      nextRunAt: new Date(Date.now() - 1000)
    })

    const executed: string[] = []
    const handleJob = async (message: JobMessage) => {
      executed.push(message.id)
    }

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob
    })

    expect(processed).toBe(1)
    expect(executed).toContain('test-runner-msg-1')

    const job = await getQueueJobById(db, 'job-success-1')
    expect(job?.status).toBe('completed')
  })

  it('schedules retry with backoff when job execution fails', async () => {
    await database.createQueueJob({
      id: 'job-retry-1',
      name: 'deliverActivity',
      payload: sampleMessage,
      attempts: 0,
      maxRetries: 3,
      nextRunAt: new Date(Date.now() - 1000)
    })

    const handleJob = async () => {
      throw new Error('503 Service Unavailable')
    }

    const before = Date.now()
    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob,
      backoffOptions: { jitter: false }
    })

    expect(processed).toBe(1)

    const job = await getQueueJobById(db, 'job-retry-1')
    expect(job?.status).toBe('pending')
    expect(job?.attempts).toBe(1)
    expect(job?.lastErrorMessage).toBe('503 Service Unavailable')
    // Attempt 1 without jitter: 1^4 + 15 = 16 seconds
    expect(job?.nextRunAt).toBeGreaterThanOrEqual(before + 15 * 1000)
  })

  it('captures to dead_letter_jobs when retries are exhausted', async () => {
    await database.createQueueJob({
      id: 'job-exhausted-1',
      name: 'deliverActivity',
      payload: sampleMessage,
      attempts: 2,
      maxRetries: 3,
      nextRunAt: new Date(Date.now() - 1000)
    })

    const handleJob = async () => {
      throw new Error('Fatal 500 Internal Error')
    }

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob
    })

    expect(processed).toBe(1)

    const job = await getQueueJobById(db, 'job-exhausted-1')
    expect(job?.status).toBe('failed')
    expect(job?.attempts).toBe(3)
    expect(job?.lastErrorMessage).toBe('Fatal 500 Internal Error')

    // Verify DLQ entry
    const dlq = await database.getDeadLetterJobById('job-exhausted-1')
    expect(dlq).not.toBeNull()
    expect(dlq?.id).toBe('job-exhausted-1')
    expect(dlq?.jobName).toBe('deliverActivity')
    expect(dlq?.errorMessage).toBe('Fatal 500 Internal Error')
    expect(dlq?.attempts).toBe(3)
    expect(dlq?.status).toBe('failed')
  })

  it('drops a delivery whose last retry failed on the network instead of dead-lettering it', async () => {
    await database.createQueueJob({
      id: 'job-network-1',
      name: DELIVER_ACTIVITY_JOB_NAME,
      payload: { ...sampleMessage, name: DELIVER_ACTIVITY_JOB_NAME },
      attempts: 2,
      maxRetries: 3,
      nextRunAt: new Date(Date.now() - 1000)
    })

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob: async () => {
        throw new SalvageableDeliveryError(
          'Delivery to https://down.test/inbox encountered network failure'
        )
      }
    })

    expect(processed).toBe(1)
    const job = await getQueueJobById(db, 'job-network-1')
    expect(job?.status).toBe('completed')
    expect(await database.getDeadLetterJobById('job-network-1')).toBeNull()
  })

  // DeliverActivityJob records no inbox failure for a 401 (it may be our
  // signature), so the dead letter is its only trace and must stay.
  it('dead-letters a delivery whose last retry got 401', async () => {
    await database.createQueueJob({
      id: 'job-unauthorized-1',
      name: DELIVER_ACTIVITY_JOB_NAME,
      payload: { ...sampleMessage, name: DELIVER_ACTIVITY_JOB_NAME },
      attempts: 2,
      maxRetries: 3,
      nextRunAt: new Date(Date.now() - 1000)
    })

    await processDueQueueJobs(database, {
      limit: 10,
      handleJob: async () => {
        throw new SalvageableDeliveryError(
          'Delivery to https://strict.test/inbox failed with salvageable status 401',
          { statusCode: 401 }
        )
      }
    })

    const job = await getQueueJobById(db, 'job-unauthorized-1')
    expect(job?.status).toBe('failed')
    expect(
      await database.getDeadLetterJobById('job-unauthorized-1')
    ).not.toBeNull()
  })

  it('prevents duplicate processing when job is already claimed', async () => {
    await database.createQueueJob({
      id: 'job-concurrent-1',
      name: 'deliverActivity',
      payload: sampleMessage,
      nextRunAt: new Date(Date.now() - 1000)
    })

    // Simulate concurrent worker claiming it first
    await database.claimQueueJob({ id: 'job-concurrent-1' })

    let called = false
    const handleJob = async () => {
      called = true
    }

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob
    })

    expect(processed).toBe(0)
    expect(called).toBe(false)
  })

  it('executes the fresh claimed payload, not discovery query older row', async () => {
    const originalMessage: JobMessage = {
      id: 'fresh-payload-msg-old',
      name: 'deliverActivity',
      data: { version: 1 }
    }
    const updatedMessage: JobMessage = {
      id: 'fresh-payload-msg-new',
      name: 'deliverActivity',
      data: { version: 2 }
    }

    await database.createQueueJob({
      id: 'job-fresh-payload-1',
      name: 'deliverActivity',
      payload: originalMessage,
      nextRunAt: new Date(Date.now() - 1000)
    })

    // Update database payload directly before runner claims
    await db
      .updateTable('queue_jobs')
      .set({
        payload: JSON.stringify(updatedMessage)
      })
      .where('id', '=', 'job-fresh-payload-1')
      .execute()

    const executedPayloads: JobMessage[] = []
    const handleJob = async (message: JobMessage) => {
      executedPayloads.push(message)
    }

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob
    })

    expect(processed).toBe(1)
    expect(executedPayloads).toHaveLength(1)
    expect(executedPayloads[0].id).toBe('fresh-payload-msg-new')
    expect(executedPayloads[0].data).toEqual({ version: 2 })
  })

  it('rejects stale settlement when job is reclaimed by another worker during execution', async () => {
    await database.createQueueJob({
      id: 'job-stale-settlement-1',
      name: 'deliverActivity',
      payload: sampleMessage,
      nextRunAt: new Date(Date.now() - 1000)
    })

    let reclaimDone = false
    const handleJob = async () => {
      // While handler is executing, backdate and simulate a concurrent stalled reclaim
      const now = Date.now()
      await db
        .updateTable('queue_jobs')
        .set({
          updated_at: new Date(now - 30 * 60 * 1000)
        })
        .where('id', '=', 'job-stale-settlement-1')
        .execute()

      const reclaimer = await database.claimQueueJob({
        id: 'job-stale-settlement-1',
        now: new Date(now),
        stalledBefore: new Date(now - 15 * 60 * 1000)
      })
      expect(reclaimer).not.toBeNull()
      reclaimDone = true
    }

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob
    })

    expect(reclaimDone).toBe(true)
    // First worker's completeQueueJob should have returned false due to token mismatch, so processedCount = 0
    expect(processed).toBe(0)

    const job = await getQueueJobById(db, 'job-stale-settlement-1')
    expect(job?.status).toBe('processing')
  })

  it('rejects a stale drop when the delivery was reclaimed by another worker during execution', async () => {
    await database.createQueueJob({
      id: 'job-stale-drop-1',
      name: DELIVER_ACTIVITY_JOB_NAME,
      payload: { ...sampleMessage, name: DELIVER_ACTIVITY_JOB_NAME },
      attempts: 2,
      maxRetries: 3,
      nextRunAt: new Date(Date.now() - 1000)
    })

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob: async () => {
        const now = Date.now()
        await db
          .updateTable('queue_jobs')
          .set({ updated_at: new Date(now - 30 * 60 * 1000) })
          .where('id', '=', 'job-stale-drop-1')
          .execute()
        await database.claimQueueJob({
          id: 'job-stale-drop-1',
          now: new Date(now),
          stalledBefore: new Date(now - 15 * 60 * 1000)
        })
        throw new SalvageableDeliveryError(
          'Delivery to https://down.test/inbox encountered network failure'
        )
      }
    })

    expect(processed).toBe(0)
    const job = await getQueueJobById(db, 'job-stale-drop-1')
    expect(job?.status).toBe('processing')
    expect(await database.getDeadLetterJobById('job-stale-drop-1')).toBeNull()
  })

  it('rejects stale retry settlement when job is reclaimed by another worker during execution', async () => {
    await database.createQueueJob({
      id: 'job-stale-retry-1',
      name: 'deliverActivity',
      payload: sampleMessage,
      attempts: 0,
      maxRetries: 3,
      nextRunAt: new Date(Date.now() - 1000)
    })

    const handleJob = async () => {
      const now = Date.now()
      await db
        .updateTable('queue_jobs')
        .set({
          updated_at: new Date(now - 30 * 60 * 1000)
        })
        .where('id', '=', 'job-stale-retry-1')
        .execute()

      await database.claimQueueJob({
        id: 'job-stale-retry-1',
        now: new Date(now),
        stalledBefore: new Date(now - 15 * 60 * 1000)
      })

      throw new Error('Temporary 503')
    }

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob
    })

    expect(processed).toBe(0)
    const job = await getQueueJobById(db, 'job-stale-retry-1')
    expect(job?.status).toBe('processing')
    expect(job?.attempts).toBe(0)
  })

  it('rejects stale terminal failure settlement when job is reclaimed by another worker during execution', async () => {
    await database.createQueueJob({
      id: 'job-stale-fail-1',
      name: 'deliverActivity',
      payload: sampleMessage,
      attempts: 2,
      maxRetries: 3,
      nextRunAt: new Date(Date.now() - 1000)
    })

    const handleJob = async () => {
      const now = Date.now()
      await db
        .updateTable('queue_jobs')
        .set({
          updated_at: new Date(now - 30 * 60 * 1000)
        })
        .where('id', '=', 'job-stale-fail-1')
        .execute()

      await database.claimQueueJob({
        id: 'job-stale-fail-1',
        now: new Date(now),
        stalledBefore: new Date(now - 15 * 60 * 1000)
      })

      throw new Error('Permanent 500')
    }

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      handleJob
    })

    expect(processed).toBe(0)
    const job = await getQueueJobById(db, 'job-stale-fail-1')
    expect(job?.status).toBe('processing')
    expect(job?.attempts).toBe(2)

    const dlq = await database.getDeadLetterJobById('job-stale-fail-1')
    expect(dlq).toBeNull()
  })

  it('starts and stops the queue runner loop', async () => {
    // A due job on each side of stop(): the first proves the loop really ran,
    // the second that nothing claims work once it has stopped. With no job the
    // handler is never called and "no calls after stop" holds vacuously.
    await database.createQueueJob({
      id: 'job-loop-1',
      name: 'deliverActivity',
      payload: { ...sampleMessage, id: 'loop-msg-1' },
      nextRunAt: new Date(Date.now() - 1000)
    })
    const executed: string[] = []
    const handleJob = async (message: JobMessage) => {
      executed.push(message.id)
    }

    const runner = startDatabaseQueueRunner(database, {
      pollIntervalMs: 20,
      handleJob
    })

    await vi.waitFor(() => expect(executed).toEqual(['loop-msg-1']))
    await runner.stop()

    await database.createQueueJob({
      id: 'job-loop-2',
      name: 'deliverActivity',
      payload: { ...sampleMessage, id: 'loop-msg-2' },
      nextRunAt: new Date(Date.now() - 1000)
    })
    // Five poll intervals: a loop still running would have claimed it.
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(executed).toEqual(['loop-msg-1'])
    expect((await getQueueJobById(db, 'job-loop-2'))?.status).toBe('pending')
  })

  it('awaits currently running job and avoids claiming subsequent jobs on shutdown drain', async () => {
    await database.createQueueJob({
      id: 'job-drain-1',
      name: 'deliverActivity',
      payload: { ...sampleMessage, id: 'drain-msg-1' },
      nextRunAt: new Date(Date.now() - 1000)
    })
    await database.createQueueJob({
      id: 'job-drain-2',
      name: 'deliverActivity',
      payload: { ...sampleMessage, id: 'drain-msg-2' },
      nextRunAt: new Date(Date.now() - 1000)
    })

    let job1Started = false
    let resolveJob1: () => void = () => {}
    const job1Promise = new Promise<void>((resolve) => {
      resolveJob1 = resolve
    })
    const executed: string[] = []

    const handleJob = async (message: JobMessage) => {
      executed.push(message.id)
      if (message.id === 'drain-msg-1') {
        job1Started = true
        await job1Promise
      }
    }

    const runner = startDatabaseQueueRunner(database, {
      pollIntervalMs: 100,
      batchSize: 5,
      handleJob
    })

    // Wait until job 1 has started executing
    while (!job1Started) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    // Initiate stop while job 1 is in-flight
    let stopResolved = false
    const stopPromise = runner.stop().then(() => {
      stopResolved = true
    })

    // Brief delay to ensure stop() didn't immediately resolve
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(stopResolved).toBe(false)

    // Complete job 1
    resolveJob1()
    await stopPromise
    expect(stopResolved).toBe(true)

    // Job 1 should be completed
    const job1 = await getQueueJobById(db, 'job-drain-1')
    expect(job1?.status).toBe('completed')

    // Job 2 should never have been claimed
    const job2 = await getQueueJobById(db, 'job-drain-2')
    expect(job2?.status).toBe('pending')
    expect(executed).toEqual(['drain-msg-1'])
  })

  it('respects timeoutMs when draining if in-flight job takes too long', async () => {
    await database.createQueueJob({
      id: 'job-timeout-drain-1',
      name: 'deliverActivity',
      payload: { ...sampleMessage, id: 'timeout-msg-1' },
      nextRunAt: new Date(Date.now() - 1000)
    })

    let jobStarted = false
    let resolveJob: () => void = () => {}
    const jobPromise = new Promise<void>((resolve) => {
      resolveJob = resolve
    })

    const handleJob = async () => {
      jobStarted = true
      await jobPromise
    }

    const runner = startDatabaseQueueRunner(database, {
      pollIntervalMs: 100,
      batchSize: 5,
      handleJob
    })

    while (!jobStarted) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    const before = Date.now()
    // Stop with 50ms timeout
    await runner.stop(50)
    const elapsed = Date.now() - before

    expect(elapsed).toBeGreaterThanOrEqual(40)
    expect(elapsed).toBeLessThan(500)

    // Clean up hanging promise
    resolveJob()
  })

  it('allows idempotent stop calls', async () => {
    const runner = startDatabaseQueueRunner(database, {
      pollIntervalMs: 50,
      handleJob: async () => {}
    })

    await Promise.all([runner.stop(), runner.stop(), runner.stop()])
  })

  it('reclaims and processes orphaned jobs stuck in processing status past stalled timeout', async () => {
    const now = Date.now()

    await database.createQueueJob({
      id: 'job-stalled-runner-1',
      name: 'deliverActivity',
      payload: sampleMessage,
      status: 'processing'
    })

    // Backdate updated_at to simulate a worker that crashed 20 minutes ago
    await db
      .updateTable('queue_jobs')
      .set({
        status: 'processing',
        updated_at: new Date(now - 20 * 60 * 1000)
      })
      .where('id', '=', 'job-stalled-runner-1')
      .execute()

    const executed: string[] = []
    const handleJob = async (message: JobMessage) => {
      executed.push(message.id)
    }

    const processed = await processDueQueueJobs(database, {
      limit: 10,
      now: new Date(now),
      handleJob,
      stalledTimeoutMs: 15 * 60 * 1000
    })

    expect(processed).toBe(1)
    expect(executed).toContain('test-runner-msg-1')

    const job = await getQueueJobById(db, 'job-stalled-runner-1')
    expect(job?.status).toBe('completed')
  })

  it('sweeps expired completed jobs while keeping recent and unfinished ones', async () => {
    const day = 24 * 60 * 60 * 1000
    const seed = async (
      id: string,
      status: 'completed' | 'pending',
      ageMs: number
    ) => {
      const at = new Date(Date.now() - ageMs)
      await database.createQueueJob({
        id,
        name: 'deliverActivity',
        payload: { ...sampleMessage, id: `${id}-msg` },
        status,
        // A pending job in the future is never claimed by the runner.
        nextRunAt: status === 'pending' ? new Date(Date.now() + day) : at
      })
      await db
        .updateTable('queue_jobs')
        .set({ updated_at: at, created_at: at })
        .where('id', '=', id)
        .execute()
    }
    await seed('sweep-old-completed', 'completed', 10 * day)
    await seed('sweep-new-completed', 'completed', 1 * day)
    await seed('sweep-old-pending', 'pending', 10 * day)

    const runner = startDatabaseQueueRunner(database, {
      pollIntervalMs: 20,
      handleJob: async () => {}
    })
    await vi.waitFor(async () =>
      expect(await getQueueJobById(db, 'sweep-old-completed')).toBeNull()
    )
    await runner.stop()

    expect(await getQueueJobById(db, 'sweep-new-completed')).not.toBeNull()
    expect(await getQueueJobById(db, 'sweep-old-pending')).not.toBeNull()
  })

  it('keeps processing jobs when the retention sweep fails', async () => {
    const purge = vi
      .spyOn(database, 'purgeCompletedQueueJobs')
      .mockRejectedValue(new Error('purge exploded'))
    // Restored in `finally`: a failed assertion must not leave the shared
    // database's purge rejecting for every later test.
    try {
      await database.createQueueJob({
        id: 'sweep-fail-job',
        name: 'deliverActivity',
        payload: { ...sampleMessage, id: 'sweep-fail-msg' },
        nextRunAt: new Date(Date.now() - 1000)
      })
      const executed: string[] = []

      const runner = startDatabaseQueueRunner(database, {
        pollIntervalMs: 20,
        handleJob: async (message) => {
          executed.push(message.id)
        }
      })
      try {
        await vi.waitFor(() => expect(executed).toContain('sweep-fail-msg'))
      } finally {
        await runner.stop()
      }

      expect(purge).toHaveBeenCalled()
    } finally {
      purge.mockRestore()
    }
  })
})
