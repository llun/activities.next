import type { Database } from '@/lib/database/types'
import type { TrainingZoneSettings } from '@/lib/fitness/trainingZones'
import { getActivityPresentation } from '@/lib/services/fitness-files/activityPresentation'
import { getActivityTitle } from '@/lib/services/fitness-files/activityTitle'
import { getTrainingZoneSettings } from '@/lib/services/fitness-files/trainingZoneSettings'
import type { FitnessFile } from '@/lib/types/database/fitnessFile'
import type { Actor } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/status'
import { getStatusDetailPath } from '@/lib/utils/getStatusDetailPath'

/** How many files the Add activity picker lists for one search. */
export const COMPARE_PICKER_LIMIT = 30

/** What the Compare page shows about one file, before its streams load. */
export interface CompareFileInfo {
  id: string
  title: string
  /** "Indoor cycling", "Running", … */
  activityLabel: string
  /** Epoch ms; a number, never a Date, across the server/client boundary. */
  startTime: number | null
  durationSeconds: number | null
  distanceMeters: number | null
  fileName: string
  /** The head unit or app that recorded it, when the file says. */
  deviceName: string | null
  hasMapData: boolean
  isPrimary: boolean
  statusPath: string | null
}

export interface ComparePageData {
  files: CompareFileInfo[]
  /**
   * Requested ids left out: not the viewer's own, deleted, or not processed
   * (no streams to compare yet).
   */
  unavailableCount: number
  candidates: CompareFileInfo[]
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

const toDeviceName = (file: FitnessFile): string | null => {
  const name = file.deviceName?.trim()
  const maker = file.deviceManufacturer?.trim()
  if (name && maker && !name.toLowerCase().startsWith(maker.toLowerCase())) {
    return `${maker} ${name}`
  }
  return name || maker || null
}

const toInfo = (
  file: FitnessFile,
  status: Status | undefined
): CompareFileInfo => {
  const post =
    status && status.type !== StatusType.enum.Announce ? status : undefined
  return {
    id: file.id,
    title: getActivityTitle({
      postSummary: post?.summary,
      postText: post?.text,
      description: file.description,
      fileName: file.fileName
    }),
    activityLabel: getActivityPresentation(file.activityType).label,
    startTime: toTime(file.activityStartTime) ?? toTime(file.createdAt),
    durationSeconds: file.totalDurationSeconds ?? null,
    distanceMeters: file.totalDistanceMeters ?? null,
    fileName: file.fileName,
    deviceName: toDeviceName(file),
    hasMapData: Boolean(file.hasMapData),
    isPrimary: Boolean(file.isPrimary),
    statusPath: post ? getStatusDetailPath(post) : null
  }
}

/**
 * Everything the Compare page needs from the database: the requested files
 * that belong to the viewer's account (in the order asked for), how many were
 * left out, the picker's files for `query`, and the viewer's zone inputs.
 * Owner-only by construction: another account's file is never read past its
 * owner check, and is counted only as "not available".
 */
export const getComparePageData = async (
  database: Database,
  { actor, fileIds, query }: { actor: Actor; fileIds: string[]; query?: string }
): Promise<ComparePageData> => {
  const accountId = actor.account?.id
  const [requested, candidateFiles, trainingZones] = await Promise.all([
    fileIds.length > 0
      ? database.getFitnessFilesByIds({ fitnessFileIds: fileIds })
      : Promise.resolve([] as FitnessFile[]),
    database.getFitnessFilesByActor({
      actorId: actor.id,
      query: query?.trim() || undefined,
      processingStatus: 'completed',
      limit: COMPARE_PICKER_LIMIT
    }),
    getTrainingZoneSettings(database, actor.id)
  ])

  // A file of another actor on the same account (a second profile) is still
  // the viewer's own, as on the Files page.
  const ownerByActorId = new Map<string, boolean>([[actor.id, true]])
  const isOwn = async (file: FitnessFile) => {
    if (file.deletedAt) return false
    if (!ownerByActorId.has(file.actorId)) {
      const fileActor = await database.getActorFromId({ id: file.actorId })
      ownerByActorId.set(
        file.actorId,
        Boolean(accountId && fileActor?.account?.id === accountId)
      )
    }
    return ownerByActorId.get(file.actorId) === true
  }

  const owned: FitnessFile[] = []
  for (const id of fileIds) {
    const file = requested.find((item) => item.id === id)
    if (file && file.processingStatus === 'completed' && (await isOwn(file))) {
      owned.push(file)
    }
  }

  const statusIds = [
    ...new Set(
      [...owned, ...candidateFiles]
        .map((file) => file.statusId)
        .filter((id): id is string => Boolean(id))
    )
  ]
  // The owner reads their own posts whatever their visibility, as the
  // calendar day details and Records do.
  const statuses =
    statusIds.length > 0
      ? await database.getStatusesByIds({
          statusIds,
          currentActorId: actor.id,
          withReplies: false
        })
      : []
  const statusById = new Map(statuses.map((status) => [status.id, status]))
  const statusFor = (file: FitnessFile) =>
    file.statusId ? statusById.get(file.statusId) : undefined

  return {
    files: owned.map((file) => toInfo(file, statusFor(file))),
    unavailableCount: fileIds.length - owned.length,
    candidates: candidateFiles
      .filter((file) => !file.deletedAt)
      .map((file) => toInfo(file, statusFor(file))),
    trainingZones
  }
}
