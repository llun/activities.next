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
 * - `processing`: still being imported, or processed for its post (pending
 *   counts too). A file with no post and no running import (never posted, or
 *   its post deleted) has nothing to run it, so it has no state;
 * - `failed`: the import or the processing gave up;
 * - `stuck`: still marked as running, or as waiting for a job that never
 *   started, long after its worker died or its job was lost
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
  // Processing runs for a post. With none (never posted, or the post was
  // deleted) nothing will run it, and a Retry would bring a deleted post back.
  if (!file.statusId) return null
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
    case 'pending':
      return isFitnessProcessingStuck(file, now) ? 'stuck' : 'processing'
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
