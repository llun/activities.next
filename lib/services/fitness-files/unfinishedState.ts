import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import {
  isFitnessImportStuck,
  isFitnessProcessingStuck
} from '@/lib/services/fitness-files/processingState'
import type {
  FitnessImportStatus,
  FitnessProcessingStatus
} from '@/lib/types/database/fitnessFile'

/**
 * Why a fitness file is not counted yet, for the fitness overview's notice and
 * the "Not processed" group on Files:
 * - `processing`: still being imported or processed (pending counts too, once
 *   the file has a post or an import batch: an upload that was never posted
 *   has nothing to run it, so it is not counted as unfinished);
 * - `failed`: the import or the processing gave up;
 * - `stuck`: still marked as running long after its worker died
 *   (`STUCK_PROCESSING_THRESHOLD_MS`);
 * - `refused`: a recording its post already has, which is never retried.
 * A finished file has no state (`null`).
 */
export type UnfinishedFileState = 'processing' | 'failed' | 'stuck' | 'refused'

export interface UnfinishedFileFacts {
  importStatus?: FitnessImportStatus | null
  importError?: string | null
  processingStatus?: FitnessProcessingStatus | null
  statusId?: string | null
  importBatchId?: string | null
  /** Milliseconds since epoch of the last status write. */
  updatedAt: number
}

export const getUnfinishedFileState = (
  file: UnfinishedFileFacts,
  now: number
): UnfinishedFileState | null => {
  if (file.importStatus === 'failed') {
    return file.importError === DUPLICATE_RECORDING_IMPORT_ERROR
      ? 'refused'
      : 'failed'
  }
  const processing = getProcessingState(file, now)
  if (file.importStatus === 'pending') {
    if (isFitnessImportStuck(file, now)) return 'stuck'
    return processing === 'failed' || processing === 'stuck'
      ? processing
      : 'processing'
  }
  return processing
}

const getProcessingState = (
  file: UnfinishedFileFacts,
  now: number
): UnfinishedFileState | null => {
  switch (file.processingStatus) {
    case 'failed':
      return 'failed'
    case 'processing':
      return isFitnessProcessingStuck(file, now) ? 'stuck' : 'processing'
    case 'pending':
      // Processing starts once a post (or an import) owns the file.
      return file.statusId || file.importBatchId ? 'processing' : null
    default:
      return null
  }
}

/**
 * What a Retry for this file calls: the import batch when the import itself
 * failed or stopped (the whole import runs again), else the post's
 * `retry-fitness` when processing failed or stopped, else the batch. A file
 * still running, a refused recording, or one with neither a post nor a batch
 * has none.
 */
export type UnfinishedRetryTarget =
  { kind: 'batch'; batchId: string } | { kind: 'status'; statusId: string }

export const getUnfinishedRetryTarget = (
  file: Pick<
    UnfinishedFileFacts,
    'importStatus' | 'statusId' | 'importBatchId'
  > & { actorId?: string },
  state: UnfinishedFileState | null,
  /**
   * The signed-in actor. A post's `retry-fitness` accepts only its own
   * author, so another actor's file on the same account retries as a batch.
   */
  viewerActorId?: string
): UnfinishedRetryTarget | null => {
  if (state !== 'failed' && state !== 'stuck') return null
  // An import that failed, or never reached its post, runs again as a batch.
  const importUnfinished =
    file.importStatus === 'failed' ||
    (file.importStatus === 'pending' && !file.statusId)
  const ownPost = viewerActorId === undefined || file.actorId === viewerActorId
  if (!importUnfinished && file.statusId && ownPost) {
    return { kind: 'status', statusId: file.statusId }
  }
  if (file.importBatchId) {
    return { kind: 'batch', batchId: file.importBatchId }
  }
  return null
}
