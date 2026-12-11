import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import { STUCK_PROCESSING_THRESHOLD_MS } from '@/lib/services/fitness-files/processingState'
import {
  getUnfinishedFileState,
  getUnfinishedRetryTarget
} from '@/lib/services/fitness-files/unfinishedState'

describe('getUnfinishedFileState', () => {
  const now = 1_800_000_000_000
  const fresh = now - 1000
  const old = now - STUCK_PROCESSING_THRESHOLD_MS - 1000

  it('has no state for a finished file, plain or imported', () => {
    expect(
      getUnfinishedFileState(
        { processingStatus: 'completed', updatedAt: fresh },
        now
      )
    ).toBeNull()
    expect(
      getUnfinishedFileState(
        {
          importStatus: 'completed',
          processingStatus: 'completed',
          updatedAt: fresh
        },
        now
      )
    ).toBeNull()
    expect(
      getUnfinishedFileState(
        { importStatus: null, processingStatus: null, updatedAt: old },
        now
      )
    ).toBeNull()
  })

  it('counts pending and running processing as processing', () => {
    expect(
      getUnfinishedFileState(
        { processingStatus: 'pending', statusId: 'status-1', updatedAt: fresh },
        now
      )
    ).toBe('processing')
    expect(
      getUnfinishedFileState(
        {
          processingStatus: 'processing',
          statusId: 'status-1',
          updatedAt: fresh
        },
        now
      )
    ).toBe('processing')
  })

  it('has no state for an upload that was never posted', () => {
    expect(
      getUnfinishedFileState(
        { processingStatus: 'pending', updatedAt: old },
        now
      )
    ).toBeNull()
  })

  it('has no state once the post is deleted, imported or not', () => {
    expect(
      getUnfinishedFileState(
        { processingStatus: 'failed', updatedAt: fresh },
        now
      )
    ).toBeNull()
    expect(
      getUnfinishedFileState(
        {
          importStatus: 'completed',
          importBatchId: 'batch-1',
          processingStatus: 'pending',
          updatedAt: old
        },
        now
      )
    ).toBeNull()
  })

  it('calls processing stuck past the threshold', () => {
    expect(
      getUnfinishedFileState(
        {
          processingStatus: 'processing',
          statusId: 'status-1',
          updatedAt: old
        },
        now
      )
    ).toBe('stuck')
  })

  it('calls processing queued past the threshold stuck', () => {
    // The job was queued but never started: the queue lost it.
    expect(
      getUnfinishedFileState(
        { processingStatus: 'pending', statusId: 'status-1', updatedAt: old },
        now
      )
    ).toBe('stuck')
    expect(
      getUnfinishedFileState(
        {
          importStatus: 'completed',
          importBatchId: 'batch-1',
          processingStatus: 'pending',
          statusId: 'status-1',
          updatedAt: old
        },
        now
      )
    ).toBe('stuck')
  })

  it('calls failed processing failed', () => {
    expect(
      getUnfinishedFileState(
        { processingStatus: 'failed', statusId: 'status-1', updatedAt: fresh },
        now
      )
    ).toBe('failed')
  })

  it('tells a refused duplicate recording from a failed import', () => {
    expect(
      getUnfinishedFileState(
        {
          importStatus: 'failed',
          importError: DUPLICATE_RECORDING_IMPORT_ERROR,
          processingStatus: 'pending',
          updatedAt: fresh
        },
        now
      )
    ).toBe('refused')
    expect(
      getUnfinishedFileState(
        {
          importStatus: 'failed',
          importError: 'Could not read the file',
          processingStatus: 'pending',
          updatedAt: fresh
        },
        now
      )
    ).toBe('failed')
  })

  it('calls a stalled pending import stuck, with or without a post', () => {
    const importing = {
      importStatus: 'pending' as const,
      importBatchId: 'batch-1',
      processingStatus: 'pending' as const
    }
    expect(
      getUnfinishedFileState({ ...importing, updatedAt: fresh }, now)
    ).toBe('processing')
    expect(getUnfinishedFileState({ ...importing, updatedAt: old }, now)).toBe(
      'stuck'
    )
    // Past its post, it is its processing that stalled.
    expect(
      getUnfinishedFileState(
        { ...importing, statusId: 'status-1', updatedAt: old },
        now
      )
    ).toBe('stuck')
  })

  it('shows failed processing under a pending import', () => {
    expect(
      getUnfinishedFileState(
        {
          importStatus: 'pending',
          importBatchId: 'batch-1',
          statusId: 'status-1',
          processingStatus: 'failed',
          updatedAt: fresh
        },
        now
      )
    ).toBe('failed')
  })
})

describe('getUnfinishedRetryTarget', () => {
  it('has none while a file is still running or was refused', () => {
    const file = { statusId: 'status-1', importBatchId: 'batch-1' }
    expect(getUnfinishedRetryTarget(file, 'processing')).toBeNull()
    expect(getUnfinishedRetryTarget(file, 'refused')).toBeNull()
    expect(getUnfinishedRetryTarget(file, null)).toBeNull()
  })

  it("retries failed or stuck processing through the file's post", () => {
    expect(
      getUnfinishedRetryTarget(
        {
          importStatus: 'completed',
          statusId: 'status-1',
          importBatchId: 'batch-1'
        },
        'failed'
      )
    ).toEqual({ kind: 'status', statusId: 'status-1' })
    expect(getUnfinishedRetryTarget({ statusId: 'status-1' }, 'stuck')).toEqual(
      { kind: 'status', statusId: 'status-1' }
    )
  })

  it('reruns the batch when the import failed or never reached a post', () => {
    expect(
      getUnfinishedRetryTarget(
        {
          importStatus: 'failed',
          statusId: 'status-1',
          importBatchId: 'batch-1'
        },
        'failed'
      )
    ).toEqual({ kind: 'batch', batchId: 'batch-1' })
    expect(
      getUnfinishedRetryTarget(
        { importStatus: 'pending', importBatchId: 'batch-1' },
        'stuck'
      )
    ).toEqual({ kind: 'batch', batchId: 'batch-1' })
  })

  it("retries another actor's post on the account as a batch", () => {
    const file = {
      actorId: 'actor-2',
      importStatus: 'completed' as const,
      statusId: 'status-1'
    }
    expect(getUnfinishedRetryTarget(file, 'failed', 'actor-1')).toBeNull()
    expect(
      getUnfinishedRetryTarget(
        { ...file, importBatchId: 'batch-1' },
        'failed',
        'actor-1'
      )
    ).toEqual({ kind: 'batch', batchId: 'batch-1' })
    expect(getUnfinishedRetryTarget(file, 'failed', 'actor-2')).toEqual({
      kind: 'status',
      statusId: 'status-1'
    })
  })

  it('has none for a file with neither a post nor a batch', () => {
    expect(getUnfinishedRetryTarget({}, 'failed')).toBeNull()
  })
})
