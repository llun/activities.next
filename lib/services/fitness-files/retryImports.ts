import { Database } from '@/lib/database/types'
import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import {
  IMPORT_FITNESS_FILES_JOB_NAME,
  IMPORT_STRAVA_ACTIVITY_JOB_NAME
} from '@/lib/jobs/names'
import { toImportErrorMessage } from '@/lib/services/fitness-files/importError'
import {
  STUCK_PROCESSING_THRESHOLD_MS,
  isFitnessImportStuck,
  isFitnessProcessingStuck
} from '@/lib/services/fitness-files/processingState'
import { getQueue } from '@/lib/services/queue'
import { getStravaActivityIdFromBatchId } from '@/lib/services/strava/activityBatch'
import { FitnessFile } from '@/lib/types/database/fitnessFile'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

export type RetryFitnessVisibility =
  'public' | 'unlisted' | 'private' | 'direct'

/**
 * A fitness file is worth retrying when its import failed, its map processing
 * failed, it was stranded in `processing` (or queued in `pending`) long enough
 * that its worker must have died or its job was lost (see
 * {@link isFitnessProcessingStuck}), or its import itself was
 * killed before it could mark `failed` — an uncatchable SIGABRT/OOM leaves the
 * file `pending` with no status (see {@link isFitnessImportStuck}). Without the
 * last case the "retry failed" endpoint would find the crash-orphan's batch (via
 * getRetriableFitnessImportBatchIds) but then skip the file itself. A genuinely
 * in-flight (recent `processing`/`pending`) file is left alone.
 */
export const isRetriableFitnessFile = (
  file: Pick<
    FitnessFile,
    | 'importStatus'
    | 'importError'
    | 'processingStatus'
    | 'statusId'
    | 'importBatchId'
    | 'updatedAt'
  >,
  now: number = Date.now()
): boolean =>
  // A recording refused as one its post already has would only be refused
  // again, or, retried without "Add to a matching post", make a second post.
  !(
    file.importStatus === 'failed' &&
    file.importError === DUPLICATE_RECORDING_IMPORT_ERROR
  ) &&
  (file.importStatus === 'failed' ||
    // Processing runs for a post. A file whose post was deleted (deletion
    // clears statusId) outside a running import is left alone: a rerun would
    // make that deleted post again.
    ((Boolean(file.statusId) || file.importStatus === 'pending') &&
      (file.processingStatus === 'failed' ||
        isFitnessProcessingStuck(
          {
            processingStatus: file.processingStatus,
            updatedAt: file.updatedAt
          },
          now
        ))) ||
    isFitnessImportStuck(
      {
        importStatus: file.importStatus,
        statusId: file.statusId,
        importBatchId: file.importBatchId,
        updatedAt: file.updatedAt
      },
      now
    ))

interface RetryFitnessImportBatchParams {
  database: Database
  batchId: string
  batchActorId: string
  files: FitnessFile[]
  visibility: RetryFitnessVisibility
  generationId?: string
  /** The upload's "Add to a matching post" box, passed on to the file importer. */
  matchExistingPosts?: boolean
  now?: number
}

/**
 * Requeues the failed/stuck files of a single import batch. Shared by the
 * per-batch retry endpoint and the per-actor "retry all" endpoint so both
 * reset state and requeue identically.
 *
 * Each status column is reset only for the files that actually failed on it: a
 * file whose import already succeeded but whose later map processing failed
 * keeps its `completed` import status, because re-running importStravaActivityJob
 * short-circuits past the importer when a statusId exists (resetting it to
 * `pending` would strand it). A `strava-activity:<id>` batch re-runs the full
 * Strava importer (re-fetching caption and photos); other batches re-run
 * the file importer with the surviving completed files as overlap context.
 *
 * Throws if the queue publish fails (after putting each file back as failed,
 * with its own reason or the queue error, or a stuck map-only retry back as
 * completed) so callers can surface the error.
 */
export const retryFitnessImportBatch = async ({
  database,
  batchId,
  batchActorId,
  files,
  visibility,
  generationId,
  matchExistingPosts = false,
  now = Date.now()
}: RetryFitnessImportBatchParams): Promise<{ retried: number }> => {
  const retriableFiles = files
    .filter((file) => isRetriableFitnessFile(file, now))
    .map((file) => ({
      file,
      importStatus: file.importStatus ?? 'pending',
      importError: file.importError ?? null,
      processingStatus: file.processingStatus ?? 'pending'
    }))

  if (retriableFiles.length === 0) {
    return { retried: 0 }
  }

  const retriableFileIds = retriableFiles.map(({ file }) => file.id)
  const overlapFitnessFileIds = files
    .filter(
      (file) =>
        file.importStatus === 'completed' &&
        file.processingStatus === 'completed' &&
        Boolean(file.statusId)
    )
    .map((file) => file.id)

  // A stuck import (still `pending` long after its worker died) is written
  // `pending` again too: that restarts its clock, so it reads as running
  // instead of offering a second Retry that would queue a duplicate import.
  const importResetFileIds = retriableFiles
    .filter(
      ({ importStatus }) =>
        importStatus === 'failed' || importStatus === 'pending'
    )
    .map(({ file }) => file.id)
  // Processing queued but never started is written `pending` again for the
  // same reason, once its import has finished (an import that is rerun
  // restarts the clock already).
  const processingResetFileIds = retriableFiles
    .filter(
      ({ importStatus, processingStatus }) =>
        processingStatus === 'failed' ||
        processingStatus === 'processing' ||
        (processingStatus === 'pending' && importStatus === 'completed')
    )
    .map(({ file }) => file.id)

  if (importResetFileIds.length > 0) {
    await database.updateFitnessFilesImportStatus({
      fitnessFileIds: importResetFileIds,
      importStatus: 'pending'
    })
  }
  if (processingResetFileIds.length > 0) {
    await database.updateFitnessFilesProcessingStatus({
      fitnessFileIds: processingResetFileIds,
      processingStatus: 'pending'
    })
  }

  const effectiveGenerationId = generationId ?? crypto.randomUUID()
  const stravaActivityId = getStravaActivityIdFromBatchId(batchId)
  const retryJob = stravaActivityId
    ? {
        // A `strava-activity:<id>` batch re-runs the full Strava importer, which
        // re-fetches the activity for its caption and photos — so `visibility`
        // is intentionally OMITTED here so the job falls back to the account's
        // configured default visibility from fitness settings. Do not add it back.
        id: getHashFromString(
          `${batchActorId}:strava-activity-retry:${batchId}:${effectiveGenerationId}`
        ),
        name: IMPORT_STRAVA_ACTIVITY_JOB_NAME,
        data: {
          actorId: batchActorId,
          stravaActivityId
        }
      }
    : {
        id: getHashFromString(
          `${batchActorId}:fitness-import-retry:${batchId}:${effectiveGenerationId}`
        ),
        name: IMPORT_FITNESS_FILES_JOB_NAME,
        data: {
          actorId: batchActorId,
          batchId,
          fitnessFileIds: retriableFileIds,
          overlapFitnessFileIds,
          visibility,
          ...(matchExistingPosts ? { matchExistingPosts } : {})
        }
      }

  try {
    await getQueue().publish(retryJob)
  } catch (error) {
    // Only the columns the reset above wrote are written back. A file that
    // was stuck goes back as `failed` (a map-only retry as `completed`, below),
    // with the queue error as its reason, never as the `pending`/`processing`
    // it was: either write stamps a fresh `updatedAt`, so it would read as
    // running again and lose its Retry for another staleness window. A file
    // that had failed gets its own state and reason back.
    const reason = `Could not queue the retry: ${toImportErrorMessage(error)}`
    const importReset = new Set(importResetFileIds)
    const processingReset = new Set(processingResetFileIds)
    await Promise.all(
      retriableFiles.map(async (item) => {
        const { id } = item.file
        try {
          // Processing first, import last: both write `importError`, and a
          // reset to `pending` cleared it, so the last write decides the
          // reason the file is left with.
          if (processingReset.has(id)) {
            if (
              (item.processingStatus === 'processing' ||
                item.processingStatus === 'pending') &&
              item.file.mapError &&
              item.file.isPrimary !== false
            ) {
              // A map-only retry parked here (the post's Retry keeps the
              // activity live while it redraws the map), or left queued by an
              // earlier batch reset: the activity is
              // fine, so it goes back to `completed` with its `mapError`,
              // which keeps its Retry a map retry, as the post's own
              // rollback does. `failed` would hide a live activity everywhere.
              await database.updateFitnessFileProcessingStatus(id, 'completed')
            } else {
              // Processing that was running (or queued) only for a completed
              // import is what failed. Otherwise the import carries the
              // failure, and a failed processing keeps its own reason.
              await database.updateFitnessFileProcessingStatus(
                id,
                'failed',
                item.processingStatus === 'failed'
                  ? (item.importError ?? undefined)
                  : reason
              )
            }
          }
          if (importReset.has(id)) {
            if (item.importStatus === 'failed') {
              await database.updateFitnessFileImportStatus(
                id,
                'failed',
                item.importError ?? undefined
              )
            } else if (
              now - item.file.updatedAt >=
              STUCK_PROCESSING_THRESHOLD_MS
            ) {
              // Stuck, with or without a post: a post does not make an import
              // that stopped any less stopped.
              await database.updateFitnessFileImportStatus(id, 'failed', reason)
            }
            // An import still running (retried for its failed processing) is
            // left as the reset wrote it: running, with no reason of its own.
            // Writing it again would clear the processing reason above.
          }
        } catch (rollbackError) {
          // Contained, so the queue error below is still logged and thrown.
          logger.error({
            message: 'Failed to roll back fitness file status',
            fitnessFileId: id,
            batchId,
            err: toLoggableError(rollbackError)
          })
        }
      })
    )

    logger.error({
      message: 'Failed to queue retry for fitness imports',
      actorId: batchActorId,
      batchId,
      retried: retriableFiles.length,
      error: reason,
      err: toLoggableError(error)
    })

    throw error
  }

  logger.info({
    message: 'Queued retry for failed fitness imports',
    actorId: batchActorId,
    batchId,
    retried: retriableFiles.length
  })

  return { retried: retriableFiles.length }
}
