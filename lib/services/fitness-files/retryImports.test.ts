import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { Database } from '@/lib/database/types'
import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import {
  IMPORT_FITNESS_FILES_JOB_NAME,
  IMPORT_STRAVA_ACTIVITY_JOB_NAME
} from '@/lib/jobs/names'
import { STUCK_PROCESSING_THRESHOLD_MS } from '@/lib/services/fitness-files/processingState'
import {
  isRetriableFitnessFile,
  retryFitnessImportBatch
} from '@/lib/services/fitness-files/retryImports'
import { getQueue } from '@/lib/services/queue'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { FitnessFile } from '@/lib/types/database/fitnessFile'

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

const NOW = 1_900_000_000_000

const file = (overrides: Partial<FitnessFile>): FitnessFile =>
  ({
    id: 'file',
    actorId: 'actor-1',
    statusId: undefined,
    path: 'fitness/file.fit',
    fileName: 'file.fit',
    fileType: 'fit',
    mimeType: 'application/vnd.ant.fit',
    bytes: 1024,
    importBatchId: 'batch-1',
    importStatus: 'pending',
    processingStatus: 'pending',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  }) as FitnessFile

const makeDatabase = () => {
  const db = {
    updateFitnessFilesImportStatus: vi.fn().mockResolvedValue(1),
    updateFitnessFilesProcessingStatus: vi.fn().mockResolvedValue(1),
    updateFitnessFileImportStatus: vi.fn().mockResolvedValue(true),
    updateFitnessFileProcessingStatus: vi.fn().mockResolvedValue(true)
  }
  return db as unknown as Database & typeof db
}

describe('isRetriableFitnessFile', () => {
  it.each<{
    description: string
    file: Partial<FitnessFile>
    expected: boolean
  }>([
    {
      description: 'failed import',
      file: { importStatus: 'failed', processingStatus: 'pending' },
      expected: true
    },
    {
      description: 'failed processing',
      file: {
        importStatus: 'completed',
        processingStatus: 'failed',
        statusId: 'status-1'
      },
      expected: true
    },
    {
      description: 'failed processing whose post was deleted',
      file: { importStatus: 'completed', processingStatus: 'failed' },
      expected: false
    },
    {
      description: 'stuck processing whose post was deleted',
      file: {
        importStatus: 'completed',
        processingStatus: 'processing',
        updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
      },
      expected: false
    },
    {
      description: 'a recording refused as one its post already has',
      file: {
        importStatus: 'failed',
        processingStatus: 'failed',
        importError: DUPLICATE_RECORDING_IMPORT_ERROR
      },
      expected: false
    },
    {
      description: 'stuck processing (old updatedAt)',
      file: {
        importStatus: 'completed',
        processingStatus: 'processing',
        statusId: 'status-1',
        updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
      },
      expected: true
    },
    {
      description: 'fresh processing (recent updatedAt)',
      file: {
        importStatus: 'completed',
        processingStatus: 'processing',
        updatedAt: NOW
      },
      expected: false
    },
    {
      description: 'fully completed',
      file: { importStatus: 'completed', processingStatus: 'completed' },
      expected: false
    },
    {
      description: 'stuck import (crash-orphan: old pending, no status)',
      file: {
        importStatus: 'pending',
        processingStatus: 'pending',
        statusId: undefined,
        updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
      },
      expected: true
    },
    {
      description: 'fresh pending import (still in-flight)',
      file: {
        importStatus: 'pending',
        processingStatus: 'pending',
        updatedAt: NOW
      },
      expected: false
    },
    {
      // Not a stuck import (it reached its post), but its processing never
      // started either.
      description: 'old pending import that already has a status',
      file: {
        importStatus: 'pending',
        processingStatus: 'pending',
        statusId: 'status-1',
        updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
      },
      expected: true
    },
    {
      description: 'processing queued long ago that never started',
      file: {
        importStatus: 'completed',
        processingStatus: 'pending',
        statusId: 'status-1',
        updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
      },
      expected: true
    },
    {
      description: 'processing queued recently',
      file: {
        importStatus: 'completed',
        processingStatus: 'pending',
        statusId: 'status-1',
        updatedAt: NOW
      },
      expected: false
    },
    {
      description: 'processing queued long ago whose post was deleted',
      file: {
        importStatus: 'completed',
        processingStatus: 'pending',
        updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
      },
      expected: false
    }
  ])('returns $expected for $description', ({ file: overrides, expected }) => {
    expect(isRetriableFitnessFile(file(overrides), NOW)).toBe(expected)
  })
})

describe('retryFitnessImportBatch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(getQueue().publish as jest.Mock).mockResolvedValue(undefined)
  })

  it('returns retried 0 and publishes nothing when no file is retriable', async () => {
    const database = makeDatabase()
    const result = await retryFitnessImportBatch({
      database,
      batchId: 'batch-1',
      batchActorId: 'actor-1',
      files: [
        file({ importStatus: 'completed', processingStatus: 'completed' })
      ],
      visibility: 'private',
      now: NOW
    })

    expect(result.retried).toBe(0)
    expect(getQueue().publish).not.toHaveBeenCalled()
  })

  it('writes a stuck import pending again, so its clock restarts', async () => {
    const database = makeDatabase()
    const result = await retryFitnessImportBatch({
      database,
      batchId: 'batch-1',
      batchActorId: 'actor-1',
      files: [
        // A crash-orphan: still pending long after its worker died, no post.
        file({
          id: 'f1',
          importStatus: 'pending',
          processingStatus: 'pending',
          updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
        })
      ],
      visibility: 'private',
      now: NOW
    })

    expect(result.retried).toBe(1)
    // Without this the row stays stuck after a refresh and offers a second
    // Retry, which would queue a duplicate import.
    expect(database.updateFitnessFilesImportStatus).toHaveBeenCalledWith({
      fitnessFileIds: ['f1'],
      importStatus: 'pending'
    })
    expect(database.updateFitnessFilesProcessingStatus).not.toHaveBeenCalled()
  })

  it('resets only the columns that failed and requeues the Strava importer without visibility', async () => {
    const database = makeDatabase()
    const result = await retryFitnessImportBatch({
      database,
      batchId: 'strava-activity:777',
      batchActorId: 'actor-1',
      files: [
        // Import succeeded, processing failed: import status must NOT be reset.
        file({
          id: 'f1',
          statusId: 'actor-1/statuses/s1',
          importStatus: 'completed',
          processingStatus: 'failed'
        })
      ],
      visibility: 'private',
      now: NOW
    })

    expect(result.retried).toBe(1)
    expect(database.updateFitnessFilesImportStatus).not.toHaveBeenCalled()
    expect(database.updateFitnessFilesProcessingStatus).toHaveBeenCalledWith({
      fitnessFileIds: ['f1'],
      processingStatus: 'pending'
    })
    expect(getQueue().publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: IMPORT_STRAVA_ACTIVITY_JOB_NAME,
        data: { actorId: 'actor-1', stravaActivityId: '777' }
      })
    )
    // Strava retries use the configured default visibility server-side, so it must be omitted.
    const job = (getQueue().publish as jest.Mock).mock.calls[0][0]
    expect(job.data).not.toHaveProperty('visibility')
    // A retry sweep runs over every failed batch an actor has. Opting it into
    // federation would deliver a Create per recovered activity.
    expect(job.data).not.toHaveProperty('publishSendNote')
  })

  it('requeues the file importer with completed overlap context for non-Strava batches', async () => {
    const database = makeDatabase()
    const result = await retryFitnessImportBatch({
      database,
      batchId: 'manual-batch',
      batchActorId: 'actor-1',
      files: [
        file({ id: 'failed', importStatus: 'failed' }),
        file({
          id: 'done',
          statusId: 'actor-1/statuses/s2',
          importStatus: 'completed',
          processingStatus: 'completed'
        })
      ],
      visibility: 'unlisted',
      now: NOW
    })

    expect(result.retried).toBe(1)
    expect(database.updateFitnessFilesImportStatus).toHaveBeenCalledWith({
      fitnessFileIds: ['failed'],
      importStatus: 'pending'
    })
    expect(getQueue().publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: IMPORT_FITNESS_FILES_JOB_NAME,
        data: expect.objectContaining({
          actorId: 'actor-1',
          batchId: 'manual-batch',
          fitnessFileIds: ['failed'],
          overlapFitnessFileIds: ['done'],
          visibility: 'unlisted'
        })
      })
    )
    // Same as the Strava branch: a recovery sweep must stay local-only.
    const job = (getQueue().publish as jest.Mock).mock.calls[0][0]
    expect(job.data).not.toHaveProperty('publishSendNote')
  })

  it('writes processing that never started pending again', async () => {
    const database = makeDatabase()
    const result = await retryFitnessImportBatch({
      database,
      batchId: 'manual-batch',
      batchActorId: 'actor-1',
      files: [
        file({
          id: 'queued',
          statusId: 'actor-1/statuses/s1',
          importStatus: 'completed',
          processingStatus: 'pending',
          updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
        })
      ],
      visibility: 'private',
      now: NOW
    })

    expect(result.retried).toBe(1)
    expect(database.updateFitnessFilesImportStatus).not.toHaveBeenCalled()
    // Restarts its clock, so it reads as queued instead of offering a second
    // Retry at once.
    expect(database.updateFitnessFilesProcessingStatus).toHaveBeenCalledWith({
      fitnessFileIds: ['queued'],
      processingStatus: 'pending'
    })
  })

  it('retries a stuck-processing file by resetting it to pending', async () => {
    const database = makeDatabase()
    const result = await retryFitnessImportBatch({
      database,
      batchId: 'strava-activity:888',
      batchActorId: 'actor-1',
      files: [
        file({
          id: 'stuck',
          statusId: 'actor-1/statuses/s3',
          importStatus: 'completed',
          processingStatus: 'processing',
          updatedAt: NOW - STUCK_PROCESSING_THRESHOLD_MS - 1
        })
      ],
      visibility: 'private',
      now: NOW
    })

    expect(result.retried).toBe(1)
    expect(database.updateFitnessFilesProcessingStatus).toHaveBeenCalledWith({
      fitnessFileIds: ['stuck'],
      processingStatus: 'pending'
    })
  })

  it('restores pre-retry state and rethrows when the queue publish fails', async () => {
    const database = makeDatabase()
    ;(getQueue().publish as jest.Mock).mockRejectedValueOnce(
      new Error('queue down')
    )

    await expect(
      retryFitnessImportBatch({
        database,
        batchId: 'manual-batch',
        batchActorId: 'actor-1',
        files: [
          file({ id: 'failed', importStatus: 'failed', importError: 'x' })
        ],
        visibility: 'private',
        now: NOW
      })
    ).rejects.toThrow('queue down')

    expect(database.updateFitnessFileImportStatus).toHaveBeenCalledWith(
      'failed',
      'failed',
      'x'
    )
  })

  it('puts stuck files back as failed when the queue publish fails', async () => {
    const database = makeDatabase()
    ;(getQueue().publish as jest.Mock).mockRejectedValueOnce(
      new Error('queue down')
    )
    const stale = NOW - STUCK_PROCESSING_THRESHOLD_MS - 1

    await expect(
      retryFitnessImportBatch({
        database,
        batchId: 'manual-batch',
        batchActorId: 'actor-1',
        files: [
          // Processing stopped mid-job.
          file({
            id: 'running',
            importStatus: 'completed',
            processingStatus: 'processing',
            statusId: 'status-1',
            updatedAt: stale
          }),
          // Processing queued but never started.
          file({
            id: 'queued',
            importStatus: 'completed',
            processingStatus: 'pending',
            statusId: 'status-2',
            updatedAt: stale
          }),
          // The import itself died before reaching a post.
          file({
            id: 'orphan',
            importStatus: 'pending',
            processingStatus: 'pending',
            updatedAt: stale
          })
        ],
        visibility: 'private',
        now: NOW
      })
    ).rejects.toThrow('queue down')

    const reason = 'Could not queue the retry: queue down'
    // Written back as running, each would restart its clock and lose its
    // Retry for another staleness window.
    for (const id of ['running', 'queued']) {
      expect(database.updateFitnessFileProcessingStatus).toHaveBeenCalledWith(
        id,
        'failed',
        reason
      )
      // Its import was never reset, so it is not written either.
      expect(database.updateFitnessFileImportStatus).not.toHaveBeenCalledWith(
        id,
        expect.anything(),
        expect.anything()
      )
    }
    expect(database.updateFitnessFileImportStatus).toHaveBeenCalledWith(
      'orphan',
      'failed',
      reason
    )
    // A processing write would clear the import's reason.
    expect(database.updateFitnessFileProcessingStatus).not.toHaveBeenCalledWith(
      'orphan',
      expect.anything(),
      expect.anything()
    )
  })

  it('keeps a failed import reason when the queue publish fails', async () => {
    const database = makeDatabase()
    ;(getQueue().publish as jest.Mock).mockRejectedValueOnce(
      new Error('queue down')
    )

    await expect(
      retryFitnessImportBatch({
        database,
        batchId: 'manual-batch',
        batchActorId: 'actor-1',
        files: [
          file({
            id: 'failed',
            importStatus: 'failed',
            importError: 'bad file',
            processingStatus: 'pending'
          })
        ],
        visibility: 'private',
        now: NOW
      })
    ).rejects.toThrow('queue down')

    expect(database.updateFitnessFileImportStatus).toHaveBeenCalledWith(
      'failed',
      'failed',
      'bad file'
    )
    // Its processing was never reset, and writing it would clear the
    // import's reason.
    expect(database.updateFitnessFileProcessingStatus).not.toHaveBeenCalled()
  })

  it('leaves an import that is still running as it is', async () => {
    const database = makeDatabase()
    ;(getQueue().publish as jest.Mock).mockRejectedValueOnce(
      new Error('queue down')
    )

    await expect(
      retryFitnessImportBatch({
        database,
        batchId: 'manual-batch',
        batchActorId: 'actor-1',
        files: [
          // Retried for its failed processing while the import still runs.
          file({
            id: 'running',
            importStatus: 'pending',
            processingStatus: 'failed',
            importError: 'No track points',
            updatedAt: NOW
          })
        ],
        visibility: 'private',
        now: NOW
      })
    ).rejects.toThrow('queue down')

    expect(database.updateFitnessFileProcessingStatus).toHaveBeenCalledWith(
      'running',
      'failed',
      'No track points'
    )
    // Written again, the import would clear that reason.
    expect(database.updateFitnessFileImportStatus).not.toHaveBeenCalled()
  })

  it('logs a rollback write that fails and still throws the queue error', async () => {
    const database = makeDatabase()
    ;(getQueue().publish as jest.Mock).mockRejectedValueOnce(
      new Error('queue down')
    )
    database.updateFitnessFileImportStatus.mockRejectedValueOnce(
      new Error('database down')
    )

    await expect(
      retryFitnessImportBatch({
        database,
        batchId: 'manual-batch',
        batchActorId: 'actor-1',
        files: [
          file({ id: 'a', importStatus: 'failed', importError: 'x' }),
          file({ id: 'b', importStatus: 'failed', importError: 'y' })
        ],
        visibility: 'private',
        now: NOW
      })
    ).rejects.toThrow('queue down')

    // The other file is still put back.
    expect(database.updateFitnessFileImportStatus).toHaveBeenCalledWith(
      'b',
      'failed',
      'y'
    )
  })

  it('gives the same job id on redelivery of the same generation', async () => {
    const database = makeDatabase()
    const generationId = 'gen-123'

    await retryFitnessImportBatch({
      database,
      batchId: 'manual-batch',
      batchActorId: 'actor-1',
      files: [file({ id: 'failed', importStatus: 'failed' })],
      visibility: 'private',
      generationId,
      now: NOW
    })
    const firstJobId = (getQueue().publish as jest.Mock).mock.calls[0][0].id

    vi.clearAllMocks()
    await retryFitnessImportBatch({
      database,
      batchId: 'manual-batch',
      batchActorId: 'actor-1',
      files: [file({ id: 'failed', importStatus: 'failed' })],
      visibility: 'private',
      generationId,
      now: NOW
    })
    const secondJobId = (getQueue().publish as jest.Mock).mock.calls[0][0].id

    expect(secondJobId).toBe(firstJobId)
  })

  it('gives different job ids for two successive retries of the same batch', async () => {
    const database = makeDatabase()

    await retryFitnessImportBatch({
      database,
      batchId: 'manual-batch',
      batchActorId: 'actor-1',
      files: [file({ id: 'failed', importStatus: 'failed' })],
      visibility: 'private',
      now: NOW
    })
    const firstJobId = (getQueue().publish as jest.Mock).mock.calls[0][0].id

    vi.clearAllMocks()
    await retryFitnessImportBatch({
      database,
      batchId: 'manual-batch',
      batchActorId: 'actor-1',
      files: [file({ id: 'failed', importStatus: 'failed' })],
      visibility: 'private',
      now: NOW
    })
    const secondJobId = (getQueue().publish as jest.Mock).mock.calls[0][0].id

    expect(secondJobId).not.toBe(firstJobId)
  })

  it('gives different job ids for two successive retries of a Strava batch while redelivery stays stable', async () => {
    const database = makeDatabase()
    const generationId = 'strava-gen-fixed'

    await retryFitnessImportBatch({
      database,
      batchId: 'strava-activity:999',
      batchActorId: 'actor-1',
      files: [file({ id: 'failed', importStatus: 'failed' })],
      visibility: 'private',
      generationId,
      now: NOW
    })
    const fixedJobId1 = (getQueue().publish as jest.Mock).mock.calls[0][0].id

    vi.clearAllMocks()
    await retryFitnessImportBatch({
      database,
      batchId: 'strava-activity:999',
      batchActorId: 'actor-1',
      files: [file({ id: 'failed', importStatus: 'failed' })],
      visibility: 'private',
      generationId,
      now: NOW
    })
    const fixedJobId2 = (getQueue().publish as jest.Mock).mock.calls[0][0].id
    expect(fixedJobId2).toBe(fixedJobId1)

    vi.clearAllMocks()
    await retryFitnessImportBatch({
      database,
      batchId: 'strava-activity:999',
      batchActorId: 'actor-1',
      files: [file({ id: 'failed', importStatus: 'failed' })],
      visibility: 'private',
      now: NOW
    })
    const freshJobId = (getQueue().publish as jest.Mock).mock.calls[0][0].id
    expect(freshJobId).not.toBe(fixedJobId1)
  })
})

describe('retryFitnessImportBatch when the queue is down, on a real database', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    await database.destroy()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // Both status writes set `importError`, and a reset to `pending` clears it,
  // so only the stored row shows which reason a file is left with.
  it('puts each file back failed with its reason, or a map retry completed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-01T00:00:00.000Z'))
    const create = async (name: string) =>
      (await database.createFitnessFile({
        actorId: ACTOR1_ID,
        path: `fitness/rollback-${name}.fit`,
        fileName: `rollback-${name}.fit`,
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 1024,
        importBatchId: 'rollback-batch'
      }))!
    const post = async (name: string) =>
      (
        await database.createNote({
          id: `${ACTOR1_ID}/statuses/rollback-${name}`,
          url: `${ACTOR1_ID}/statuses/rollback-${name}`,
          actorId: ACTOR1_ID,
          text: '',
          to: [],
          cc: []
        })
      ).id
    // Import failed before processing ran.
    const failed = await create('failed')
    await database.updateFitnessFileImportStatus(
      failed.id,
      'failed',
      'Could not read the file'
    )
    // The importer died before reaching a post.
    const orphan = await create('orphan')
    // The importer died after its processing had already failed: both columns
    // are reset, so the order of the writes decides the reason it keeps.
    const both = await create('both')
    await database.updateFitnessFileProcessingStatus(
      both.id,
      'failed',
      'No track points'
    )
    // A recording that failed to join an existing post keeps that post, and
    // a Retry that never ran left its import `pending` with it.
    const joining = await create('joining')
    await database.updateFitnessFileStatus(joining.id, await post('joining'))
    // Processing failed for a finished import.
    const processingFailed = await create('processing-failed')
    await database.updateFitnessFileImportStatus(
      processingFailed.id,
      'completed'
    )
    await database.updateFitnessFileStatus(
      processingFailed.id,
      await post('processing-failed')
    )
    await database.updateFitnessFileProcessingStatus(
      processingFailed.id,
      'failed',
      'No track points'
    )
    // Processing queued for a finished import and never started.
    const queued = await create('queued')
    await database.updateFitnessFileImportStatus(queued.id, 'completed')
    await database.updateFitnessFileStatus(queued.id, await post('queued'))
    // A map-only retry parked here (its activity is live), whose worker died.
    const mapRetry = await create('map-retry')
    await database.updateFitnessFileImportStatus(mapRetry.id, 'completed')
    await database.updateFitnessFileStatus(mapRetry.id, await post('map-retry'))
    await database.updateFitnessFileActivityData(mapRetry.id, {
      mapError: 'Could not render the route map'
    })
    await database.updateFitnessFileProcessingStatus(mapRetry.id, 'processing')
    // An earlier batch reset left this one queued, and its message was lost.
    const mapQueued = await create('map-queued')
    await database.updateFitnessFileImportStatus(mapQueued.id, 'completed')
    await database.updateFitnessFileStatus(
      mapQueued.id,
      await post('map-queued')
    )
    await database.updateFitnessFileActivityData(mapQueued.id, {
      mapError: 'Could not render the route map'
    })
    // A second recording of a post owns no map, so a map error left on it
    // does not make it a map retry.
    const secondary = await create('secondary')
    await database.updateFitnessFileImportStatus(secondary.id, 'completed')
    await database.updateFitnessFileStatus(
      secondary.id,
      await post('secondary')
    )
    await database.updateFitnessFilePrimary(secondary.id, false)
    await database.updateFitnessFileActivityData(secondary.id, {
      mapError: 'Could not render the route map'
    })
    await database.updateFitnessFileProcessingStatus(secondary.id, 'processing')

    vi.setSystemTime(
      new Date(Date.now() + STUCK_PROCESSING_THRESHOLD_MS + 60_000)
    )
    ;(getQueue().publish as jest.Mock).mockRejectedValueOnce(
      new Error('queue down')
    )
    const files = await Promise.all(
      [
        failed,
        orphan,
        both,
        joining,
        processingFailed,
        queued,
        mapRetry,
        mapQueued,
        secondary
      ].map(async ({ id }) => (await database.getFitnessFile({ id }))!)
    )

    await expect(
      retryFitnessImportBatch({
        database,
        batchId: 'rollback-batch',
        batchActorId: ACTOR1_ID,
        files,
        visibility: 'private',
        now: Date.now()
      })
    ).rejects.toThrow('queue down')

    const read = async (id: string) => {
      const row = (await database.getFitnessFile({ id }))!
      return [row.importStatus, row.processingStatus, row.importError]
    }
    const reason = 'Could not queue the retry: queue down'
    expect(await read(failed.id)).toEqual([
      'failed',
      'pending',
      'Could not read the file'
    ])
    expect(await read(orphan.id)).toEqual(['failed', 'pending', reason])
    // The import write comes last: the import is what failed this time.
    expect(await read(both.id)).toEqual(['failed', 'failed', reason])
    // Its post does not make the stopped import any less stuck.
    expect(await read(joining.id)).toEqual(['failed', 'pending', reason])
    expect(await read(processingFailed.id)).toEqual([
      'completed',
      'failed',
      'No track points'
    ])
    expect(await read(queued.id)).toEqual(['completed', 'failed', reason])
    // Back to a live activity whose map still needs its own Retry.
    expect(await read(mapRetry.id)).toEqual([
      'completed',
      'completed',
      undefined
    ])
    expect((await database.getFitnessFile({ id: mapRetry.id }))!.mapError).toBe(
      'Could not render the route map'
    )
    expect(await read(mapQueued.id)).toEqual([
      'completed',
      'completed',
      undefined
    ])
    expect(await read(secondary.id)).toEqual(['completed', 'failed', reason])
  })
})
