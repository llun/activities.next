import crypto from 'crypto'

import { Database } from '@/lib/database/types'
import {
  SAME_ACTIVITY_OVERLAP_THRESHOLD,
  getOverlapRatio,
  isSameRecording
} from '@/lib/jobs/fitnessImportOverlap'
import { importFitnessFiles } from '@/lib/jobs/importFitnessFilesJob'
import {
  deleteFitnessFile,
  saveFitnessFile
} from '@/lib/services/fitness-files'
import {
  isParseableFitnessFileType,
  parseFitnessFile
} from '@/lib/services/fitness-files/parseFitnessFile'
import { getFitnessFileType } from '@/lib/services/fitness-files/types'
import { FitnessFile } from '@/lib/types/database/fitnessFile'
import { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/** Why a file was refused, in the words the activity page shows. */
export interface AddRecordingRefusal {
  /** What happened, the Alert's bold line. */
  error: string
  /** Why, and the rule that decided it. */
  description: string
}

export type AddRecordingOutcome =
  | { result: 'added'; fitnessFileId: string; statusId: string }
  | { result: 'not_found' }
  | ({ result: 'refused' } & AddRecordingRefusal)

const THRESHOLD_PERCENT = Math.round(SAME_ACTIVITY_OVERLAP_THRESHOLD * 100)
const RULE_SENTENCE = `A recording joins an activity only when they overlap for at least ${THRESHOLD_PERCENT}% of the shorter one.`
const NO_MATCH_TITLE = "This recording doesn't match this activity"

export const UNREADABLE_RECORDING: AddRecordingRefusal = {
  error: "This file couldn't be read",
  description: 'Choose a .fit, .gpx or .tcx file recorded during this activity.'
}

export const DUPLICATE_RECORDING: AddRecordingRefusal = {
  error: 'This recording is already on this activity',
  description:
    'It has the same start, length and device as one of its recordings.'
}

const toStartTimeMs = (value: FitnessFile['activityStartTime']) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

interface RecordingTimes {
  startTimeMs: number
  durationSeconds: number
  deviceName?: string | null
  deviceManufacturer?: string | null
}

const toRecordingTimes = (file: FitnessFile): RecordingTimes | null => {
  const startTimeMs = toStartTimeMs(file.activityStartTime)
  const durationSeconds = file.totalDurationSeconds
  if (
    typeof startTimeMs !== 'number' ||
    typeof durationSeconds !== 'number' ||
    durationSeconds <= 0
  ) {
    return null
  }
  return {
    startTimeMs,
    durationSeconds,
    deviceName: file.deviceName ?? null,
    deviceManufacturer: file.deviceManufacturer ?? null
  }
}

/**
 * Decides whether a recording may join an activity: the importers' own rule
 * (at least 80% of the shorter recording overlapping one of the activity's
 * recordings in time), and never a recording the activity already has. Pure, so
 * the refusal the page shows is the rule the import applies.
 */
export const checkRecordingMatchesActivity = ({
  candidate,
  activityFiles
}: {
  candidate: RecordingTimes | null
  activityFiles: FitnessFile[]
}): AddRecordingRefusal | null => {
  if (!candidate) {
    return {
      error: NO_MATCH_TITLE,
      description: `The file has no start time or length, so it can't be matched to this activity. ${RULE_SENTENCE}`
    }
  }
  const existing = activityFiles
    .map(toRecordingTimes)
    .filter((times): times is RecordingTimes => times !== null)
  if (existing.length === 0) {
    return {
      error: NO_MATCH_TITLE,
      description: `This activity's recordings have no start time to match against. ${RULE_SENTENCE}`
    }
  }
  if (existing.some((times) => isSameRecording(candidate, times))) {
    return DUPLICATE_RECORDING
  }
  const toActivity = (times: RecordingTimes, id: string) => ({
    id,
    startTimeMs: times.startTimeMs,
    durationSeconds: times.durationSeconds
  })
  const best = Math.max(
    ...existing.map((times) =>
      getOverlapRatio(
        toActivity(candidate, 'candidate'),
        toActivity(times, 'existing')
      )
    )
  )
  if (best >= SAME_ACTIVITY_OVERLAP_THRESHOLD) return null
  // Floored, so a refused file never reads as overlapping by the threshold.
  const percent = Math.floor(best * 100)
  return {
    error: NO_MATCH_TITLE,
    description:
      percent > 0
        ? `It overlaps this activity for ${percent}% of the shorter recording. ${RULE_SENTENCE}`
        : `It doesn't overlap this activity's time at all. ${RULE_SENTENCE}`
  }
}

const discardUpload = async (database: Database, fitnessFileId: string) => {
  try {
    const deleted = await deleteFitnessFile(database, fitnessFileId)
    if (!deleted) {
      logger.error({
        message: 'Failed to delete a refused recording',
        fitnessFileId
      })
    }
  } catch (error) {
    logger.error({
      message: 'Failed to delete a refused recording',
      fitnessFileId,
      err: toLoggableError(error)
    })
  }
}

/**
 * Adds an uploaded recording to one of the owner's activity posts, or refuses
 * it. The file is read and checked before anything is stored, so a refused
 * file costs no storage; an accepted one is stored and merged by
 * `importFitnessFiles` with the post's recordings as its overlap context and
 * the post named as the one it must land on, so it joins as a secondary
 * recording (the post's primary, text and visibility stay as they are).
 *
 * Call it under the actor's import lock: it is the same critical section as
 * the importers'.
 */
export const addRecordingToStatus = async ({
  database,
  actor,
  statusId,
  file
}: {
  database: Database
  actor: Actor
  statusId: string
  file: File
}): Promise<AddRecordingOutcome> => {
  const status = await database.getStatus({ statusId, withReplies: false })
  if (!status || status.actorId !== actor.id) return { result: 'not_found' }

  const activityFiles = await database.getFitnessFilesByStatus({
    statusId: status.id
  })
  if (activityFiles.length === 0) return { result: 'not_found' }

  let fileType: string
  try {
    fileType = getFitnessFileType(file.name, file.type)
  } catch {
    return { result: 'refused', ...UNREADABLE_RECORDING }
  }
  if (!isParseableFitnessFileType(fileType)) {
    return { result: 'refused', ...UNREADABLE_RECORDING }
  }

  let candidate: RecordingTimes | null
  try {
    const activityData = await parseFitnessFile({
      fileType,
      buffer: Buffer.from(await file.arrayBuffer())
    })
    candidate =
      activityData.startTime && activityData.totalDurationSeconds > 0
        ? {
            startTimeMs: activityData.startTime.getTime(),
            durationSeconds: activityData.totalDurationSeconds,
            deviceName: activityData.deviceName ?? null,
            deviceManufacturer: activityData.deviceManufacturer ?? null
          }
        : null
  } catch {
    return { result: 'refused', ...UNREADABLE_RECORDING }
  }

  const refusal = checkRecordingMatchesActivity({ candidate, activityFiles })
  if (refusal) return { result: 'refused', ...refusal }

  const batchId = crypto.randomUUID()
  const saved = await saveFitnessFile(database, actor, {
    file,
    importBatchId: batchId
  })
  if (!saved) throw new Error('Failed to store the recording')

  try {
    await importFitnessFiles(database, {
      actorId: actor.id,
      batchId,
      fitnessFileIds: [saved.id],
      overlapFitnessFileIds: activityFiles.map((item) => item.id),
      // Only read for a new post, which this never makes: the post the file
      // must land on is named below, and a run that would land anywhere else
      // fails instead.
      visibility: 'private',
      expectedExistingStatusId: status.id
    })
  } catch (error) {
    await discardUpload(database, saved.id)
    throw error
  }

  const stored = await database.getFitnessFile({ id: saved.id })
  if (stored?.statusId !== status.id) {
    // The import refused it after all (it failed to parse the second time, or
    // the post went away meanwhile). Nothing to keep.
    await discardUpload(database, saved.id)
    throw new Error(
      stored?.importError ?? 'The recording did not join the activity'
    )
  }

  return { result: 'added', fitnessFileId: saved.id, statusId: status.id }
}
