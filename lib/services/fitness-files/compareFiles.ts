import type { StatusFitnessFileItem } from '@/lib/client/fitnessFiles'
import type { Database } from '@/lib/database/types'
import { MAX_COMPARE_FILES } from '@/lib/fitness/compareStreams'
import type { TrainingZoneSettings } from '@/lib/fitness/trainingZones'
import { getActivityPresentation } from '@/lib/services/fitness-files/activityPresentation'
import { getActivityTitle } from '@/lib/services/fitness-files/activityTitle'
import { getStatusFitnessFiles } from '@/lib/services/fitness-files/statusFitnessFiles'
import { getTrainingZoneSettings } from '@/lib/services/fitness-files/trainingZoneSettings'
import type { Actor } from '@/lib/types/domain/actor'
import { type Status, StatusType } from '@/lib/types/domain/status'
import { getDeviceDisplayLabel } from '@/lib/utils/fitnessDeviceBrands'

/** What the Compare page shows about one recording, before its streams load. */
export interface CompareFileInfo {
  id: string
  /**
   * The device that recorded it, else its file name: what tells recordings of
   * one activity apart (the recording picker's `getRecordingLabel`).
   */
  label: string
  /** "Indoor cycling", "Running", … */
  activityLabel: string
  /** Epoch ms; a number, never a Date, across the server/client boundary. */
  startTime: number | null
  durationSeconds: number | null
  distanceMeters: number | null
  fileName: string
  hasMapData: boolean
  isPrimary: boolean
}

export interface ComparePageData {
  /** The activity's title, as its post shows it. */
  activityTitle: string
  /** The recordings on the page, in the order asked for. */
  files: CompareFileInfo[]
  /**
   * Asked-for ids left out: not one of this activity's recordings, deleted,
   * or not processed (no streams to compare yet).
   */
  unavailableCount: number
  /** This activity's other processed recordings, for Add recording. */
  candidates: CompareFileInfo[]
  /** How many processed recordings the activity has in all. */
  recordingCount: number
  trainingZones: TrainingZoneSettings | null
}

const toTime = (value: unknown): number | null => {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

const toInfo = (file: StatusFitnessFileItem): CompareFileInfo => ({
  id: file.id,
  label:
    file.deviceGearName?.trim() ||
    getDeviceDisplayLabel(file.deviceName, file.deviceManufacturer) ||
    file.fileName,
  activityLabel: getActivityPresentation(file.activityType).label,
  startTime: toTime(file.activityStartTime),
  durationSeconds: file.totalDurationSeconds ?? null,
  distanceMeters: file.totalDistanceMeters ?? null,
  fileName: file.fileName,
  hasMapData: Boolean(file.hasMapData),
  isPrimary: Boolean(file.isPrimary)
})

/**
 * Whether `actor` may compare the recordings of `status`: only the owner of a
 * local fitness post, as for the activity page's other owner controls.
 */
export const canCompareStatusRecordings = (
  status: Status,
  actor: Actor | null | undefined
): boolean =>
  Boolean(
    actor &&
    status.type === StatusType.enum.Note &&
    status.isLocalActor &&
    status.actorId === actor.id
  )

/**
 * Everything the Compare page of one activity needs: the recordings asked for
 * (only this activity's own, processed ones, in the order asked; the first
 * `MAX_COMPARE_FILES` of them all when none are asked for), how many asked-for
 * ids were left out, the activity's other recordings for Add recording, and
 * the owner's zone inputs. The caller has checked `canCompareStatusRecordings`.
 */
export const getComparePageData = async (
  database: Database,
  {
    actor,
    status,
    fileIds
  }: { actor: Actor; status: Status; fileIds: string[] }
): Promise<ComparePageData> => {
  const [statusFiles, trainingZones] = await Promise.all([
    getStatusFitnessFiles(database, status.id),
    getTrainingZoneSettings(database, actor.id)
  ])
  // Primary first, then by start time (the database's order for a status).
  const recordings = statusFiles.filter(
    (file) =>
      file.processingStatus === 'completed' && file.actorId === status.actorId
  )
  const byId = new Map(recordings.map((file) => [file.id, file]))

  const selected =
    fileIds.length > 0
      ? fileIds
          .map((id) => byId.get(id))
          .filter((file): file is StatusFitnessFileItem => Boolean(file))
          .slice(0, MAX_COMPARE_FILES)
      : recordings.slice(0, MAX_COMPARE_FILES)
  const selectedIds = new Set(selected.map((file) => file.id))

  const post = status.type === StatusType.enum.Note ? status : undefined
  const primary = recordings.find((file) => file.isPrimary) ?? recordings[0]

  return {
    activityTitle: getActivityTitle({
      postSummary: post?.summary,
      postText: post?.text,
      description: primary?.description,
      fileName: primary?.fileName ?? ''
    }),
    files: selected.map(toInfo),
    unavailableCount: fileIds.filter((id) => !byId.has(id)).length,
    candidates: recordings
      .filter((file) => !selectedIds.has(file.id))
      .map(toInfo),
    recordingCount: recordings.length,
    trainingZones
  }
}
