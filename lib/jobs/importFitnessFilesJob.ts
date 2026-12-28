import { z } from 'zod'

import {
  statusRecipientsCC,
  statusRecipientsTo
} from '@/lib/actions/createNote'
import { Database } from '@/lib/database/types'
import { isIsolatedFromFitnessImport } from '@/lib/jobs/fitnessImportIsolation'
import {
  DUPLICATE_RECORDING_IMPORT_ERROR,
  OVERLAP_CONTEXT_SCAN_LIMIT,
  SAME_ACTIVITY_OVERLAP_THRESHOLD,
  assignActivitiesToStatusIds,
  getOverlapContextFitnessFileIds,
  groupFitnessActivitiesByOverlap,
  isSameRecording
} from '@/lib/jobs/fitnessImportOverlap'
import { PROCESS_FITNESS_FILE_JOB_NAME } from '@/lib/jobs/names'
import { isMovedActor } from '@/lib/services/accounts/movedAccount'
import { getFitnessFileBuffer } from '@/lib/services/fitness-files'
import { deleteEmailMapImage } from '@/lib/services/fitness-files/emailMapImage'
import { toImportErrorMessage } from '@/lib/services/fitness-files/importError'
import { withImportLock } from '@/lib/services/fitness-files/importLock'
import {
  isParseableFitnessFileType,
  parseFitnessFile
} from '@/lib/services/fitness-files/parseFitnessFile'
import {
  ROUTE_MAP_UPDATE_ERROR,
  owesRouteMapUpdate
} from '@/lib/services/fitness-files/sendRouteMapUpdate'
import { linkFitnessFileDeviceGear } from '@/lib/services/fitness-gears/resolveDeviceGear'
import { getQueue } from '@/lib/services/queue'
import { JobMessage } from '@/lib/services/queue/type'
import { addStatusToTimelines } from '@/lib/services/timelines'
import { Mention } from '@/lib/types/activitypub'
import { FitnessFile } from '@/lib/types/database/fitnessFile'
import { Actor, getMention } from '@/lib/types/domain/actor'
import { getLocalStatusId } from '@/lib/utils/activitypubId'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { MastodonVisibility } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'
import { generatePublicId } from '@/lib/utils/publicId'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { createJobHandle } from './createJobHandle'
import { IMPORT_FITNESS_FILES_JOB_NAME } from './names'

const Visibility = z.enum(['public', 'unlisted', 'private', 'direct'])

const JobData = z.object({
  actorId: z.string(),
  batchId: z.string(),
  fitnessFileIds: z.array(z.string()).min(1),
  overlapFitnessFileIds: z.array(z.string()).default([]),
  // Private when a publisher omits it: the safe failure for a post that
  // would otherwise federate publicly with GPS-derived content.
  visibility: Visibility.default('private'),
  // Whether a completed import here should email the actor.
  //
  // Set by the ORIGINATING publisher, never inferred here. This job is the
  // single funnel for every bulk import in the repo — the Strava archive
  // walker, the multi-file upload endpoint, the retry-all path and the
  // recovery scripts all come through it — and each of those is a batch where
  // "a status was newly created" is true for every activity in it. Inferring
  // the flag from that would mail once per activity: a 500-ride archive import
  // would send 500 emails.
  //
  // Only an unattended, single-activity import sets it: the Strava webhook.
  // Defaulting to false means a new caller is silent until it opts in, which is
  // the safe direction to be wrong in.
  notifyOnComplete: z.boolean().optional().default(false),
  // Whether a status newly created here should federate its Create.
  //
  // Same reasoning as notifyOnComplete, and set by the same single caller: this
  // job funnels every bulk import, so inferring the flag from "a status was
  // created" would deliver one Create per activity — a 500-ride archive import
  // would flood every follower's timeline. Only the Strava webhook, which
  // carries exactly one freshly recorded activity, opts in.
  //
  // An import that reuses an existing status never federates regardless of this
  // flag: see the publishSendNote expression on the process job below.
  publishSendNote: z.boolean().optional().default(false),
  // Whether a status newly created here is stamped with the moment the import
  // ran instead of being backdated to the activity's start time.
  //
  // Backdating is the default because every other caller imports HISTORY: the
  // Strava archive walker, a multi-file upload of last season's rides, the
  // retry-all path and the recovery scripts all replay activities that happened
  // long before the import did, and a post stamped `now` would jump years of
  // riding to the top of the timeline (and, on the recovery paths, of the
  // followers' too).
  //
  // The Strava webhook is the one caller where the opposite is true: the
  // activity was recorded minutes ago and the post IS the news of it, so
  // backdating buried it below whatever was posted while the ride was still in
  // progress — a four-hour ride landed four hours down the timeline. The
  // activity's own start time is not lost by this: it lives on
  // `fitness_files.activityStartTime`, which is what every fitness surface
  // reads for the activity date.
  //
  // Set by the ORIGINATING publisher for the same reason as the two flags
  // above, and defaults to false so a new caller keeps the historical
  // behaviour until it opts in.
  postAtImportTime: z.boolean().optional().default(false),
  // Provider imports may upgrade an existing activity's data source when the
  // new file includes a route or a richer recording format.
  preferRicherPrimary: z.boolean().optional().default(false),
  // A provider may replace its own earlier revision without changing the post.
  replacePrimaryFileId: z.string().optional(),
  // A retry of a primary provider file must keep the generated-map pointer
  // until the processing job can replace or remove the previous attachment.
  preserveExistingMapOnRetry: z.boolean().optional().default(false),
  // Revisions must not create a replacement post if the owner deleted the
  // original while an import was in flight.
  expectedExistingStatusId: z.string().optional(),
  // The upload's "Add to a matching post" box: look for the actor's existing
  // activity posts each file overlaps (the window the Strava import scans)
  // instead of grouping only the files of this batch, and refuse a file that
  // is a recording such a post already has. Off unless the owner ticked it.
  matchExistingPosts: z.boolean().optional().default(false)
})

const ACTOR_NOT_FOUND_IMPORT_ERROR = 'Actor not found for fitness import'
const MISSING_FITNESS_FILE_IMPORT_ERROR = 'Fitness file missing during import'

type ParsedImportFileSource = 'target' | 'overlap'

interface ParsedImportFile {
  fitnessFile: FitnessFile
  totalDurationSeconds: number
  startTimeMs?: number
  source: ParsedImportFileSource
  hasCoordinates?: boolean
  deviceName?: string | null
  deviceManufacturer?: string | null
}

const sortFilesByActivityStart = (files: ParsedImportFile[]) => {
  return [...files].sort((first, second) => {
    const firstStart = first.startTimeMs ?? Number.MAX_SAFE_INTEGER
    const secondStart = second.startTimeMs ?? Number.MAX_SAFE_INTEGER

    if (firstStart !== secondStart) {
      return firstStart - secondStart
    }

    if (first.fitnessFile.createdAt !== second.fitnessFile.createdAt) {
      return first.fitnessFile.createdAt - second.fitnessFile.createdAt
    }

    return first.fitnessFile.id.localeCompare(second.fitnessFile.id)
  })
}

const selectPrimaryTargetFile = (
  orderedTargetGroup: ParsedImportFile[]
): ParsedImportFile => {
  const outdoorFiles = orderedTargetGroup.filter((item) => item.hasCoordinates)

  if (outdoorFiles.length === 0) {
    return orderedTargetGroup[0]
  }

  const sorted = [...outdoorFiles]
    .map((file) => ({ file, tiebreak: Math.random() }))
    .sort((a, b) => {
      if (a.file.totalDurationSeconds !== b.file.totalDurationSeconds) {
        return b.file.totalDurationSeconds - a.file.totalDurationSeconds
      }

      const startA = a.file.startTimeMs ?? Number.MAX_SAFE_INTEGER
      const startB = b.file.startTimeMs ?? Number.MAX_SAFE_INTEGER
      if (startA !== startB) {
        return startA - startB
      }

      return a.tiebreak - b.tiebreak
    })
    .map(({ file }) => file)

  return sorted[0]
}

const primaryQuality = (item: ParsedImportFile) =>
  Number(Boolean(item.hasCoordinates)) * 4 +
  Number(item.fitnessFile.fileType === 'fit') * 2 +
  Number(item.totalDurationSeconds > 0)

const buildParsedFileFromStoredActivity = ({
  fitnessFile,
  source
}: {
  fitnessFile: FitnessFile
  source: ParsedImportFileSource
}): ParsedImportFile | null => {
  if (
    typeof fitnessFile.totalDurationSeconds !== 'number' ||
    fitnessFile.totalDurationSeconds <= 0
  ) {
    return null
  }

  return {
    fitnessFile,
    totalDurationSeconds: fitnessFile.totalDurationSeconds,
    source,
    hasCoordinates: fitnessFile.hasMapData ?? false,
    deviceName: fitnessFile.deviceName ?? null,
    deviceManufacturer: fitnessFile.deviceManufacturer ?? null,
    ...(typeof fitnessFile.activityStartTime === 'number'
      ? { startTimeMs: fitnessFile.activityStartTime }
      : null)
  }
}

const groupFilesByOverlap = (
  files: ParsedImportFile[]
): ParsedImportFile[][] => {
  const withTimestamps = files.filter(
    (item) =>
      typeof item.startTimeMs === 'number' && item.totalDurationSeconds > 0
  )
  const withoutTimestamps = files.filter(
    (item) =>
      typeof item.startTimeMs !== 'number' || item.totalDurationSeconds <= 0
  )

  const fileById = new Map(
    withTimestamps.map((item) => [item.fitnessFile.id, item])
  )
  const overlapGroups = groupFitnessActivitiesByOverlap(
    withTimestamps.map((item) => ({
      id: item.fitnessFile.id,
      startTimeMs: item.startTimeMs as number,
      durationSeconds: item.totalDurationSeconds
    })),
    SAME_ACTIVITY_OVERLAP_THRESHOLD
  )

  return [
    ...overlapGroups.map((group) =>
      group
        .map((entry) => fileById.get(entry.id))
        .filter((item): item is ParsedImportFile => Boolean(item))
    ),
    ...withoutTimestamps.map((item) => [item])
  ].sort((firstGroup, secondGroup) => {
    const firstStart = firstGroup[0]?.startTimeMs ?? Number.MAX_SAFE_INTEGER
    const secondStart = secondGroup[0]?.startTimeMs ?? Number.MAX_SAFE_INTEGER
    return firstStart - secondStart
  })
}

const toOverlapActivity = (item: ParsedImportFile) =>
  typeof item.startTimeMs === 'number' && item.totalDurationSeconds > 0
    ? {
        id: item.fitnessFile.id,
        startTimeMs: item.startTimeMs,
        durationSeconds: item.totalDurationSeconds
      }
    : null

/**
 * Splits an overlap group that reaches more than one existing post into one
 * group per post, so a run never merges two posts or moves a file between them.
 *
 * Overlap grouping is transitive, so one long recording (a trainer session
 * covering a short warm-up route and the main route after it) pulls every post
 * it overlaps into a single group. Each file that already belongs to a post
 * stays in that post's group; each file that has no post yet (a new
 * recording) joins the post IT overlaps most (`assignActivitiesToStatusIds`),
 * ties to the earliest. A revision's own status still takes all of them, as in
 * the single-post case.
 */
const splitGroupByExistingStatus = (
  group: ParsedImportFile[],
  revisionStatusIds: Set<string>
): ParsedImportFile[][] => {
  const orderedGroup = sortFilesByActivityStart(group)
  const statusIds = [
    ...new Set(
      orderedGroup
        .map((item) => item.fitnessFile.statusId)
        .filter((id): id is string => Boolean(id))
    )
  ]
  if (statusIds.length <= 1) {
    return [group]
  }

  const unassigned = orderedGroup.filter((item) => !item.fitnessFile.statusId)
  const revisionStatusId = statusIds.find((statusId) =>
    revisionStatusIds.has(statusId)
  )
  const assigned = revisionStatusId
    ? new Map<string, string | null>()
    : assignActivitiesToStatusIds({
        activities: unassigned
          .map(toOverlapActivity)
          .filter((activity) => activity !== null),
        candidates: orderedGroup.flatMap((item) => {
          const activity = toOverlapActivity(item)
          const statusId = item.fitnessFile.statusId
          return activity && statusId ? [{ ...activity, statusId }] : []
        })
      })
  const joinedStatusId = (item: ParsedImportFile) =>
    revisionStatusId ?? assigned.get(item.fitnessFile.id) ?? statusIds[0]

  return statusIds.map((statusId) => [
    ...orderedGroup.filter((item) => item.fitnessFile.statusId === statusId),
    ...unassigned.filter((item) => joinedStatusId(item) === statusId)
  ])
}

const isSameParsedRecording = (
  first: ParsedImportFile,
  second: ParsedImportFile
) =>
  typeof first.startTimeMs === 'number' &&
  typeof second.startTimeMs === 'number' &&
  isSameRecording(
    {
      startTimeMs: first.startTimeMs,
      durationSeconds: first.totalDurationSeconds,
      deviceName: first.deviceName,
      deviceManufacturer: first.deviceManufacturer
    },
    {
      startTimeMs: second.startTimeMs,
      durationSeconds: second.totalDurationSeconds,
      deviceName: second.deviceName,
      deviceManufacturer: second.deviceManufacturer
    }
  )

/**
 * Adds, as overlap context, the actor's files that already belong to a post
 * and sit near one of this run's parsed recordings: the same candidates the
 * Strava import passes as `overlapFitnessFileIds`, found here after parsing
 * because an uploaded file's start is only known once it is read. The >=80%
 * decision stays with the grouping below.
 */
const addExistingPostContext = async ({
  database,
  actorId,
  parsedFiles,
  knownFitnessFileIds
}: {
  database: Database
  actorId: string
  parsedFiles: ParsedImportFile[]
  knownFitnessFileIds: Set<string>
}) => {
  const contextIds = new Set<string>()
  for (const item of parsedFiles) {
    if (
      item.source !== 'target' ||
      typeof item.startTimeMs !== 'number' ||
      item.totalDurationSeconds <= 0
    ) {
      continue
    }
    const windowMs = Math.max(
      item.totalDurationSeconds * 1000 * 2,
      60 * 60 * 1000
    )
    const candidates = await database.getFitnessFilesByActor({
      actorId,
      startDate: new Date(item.startTimeMs - windowMs),
      endDate: new Date(item.startTimeMs + windowMs),
      limit: OVERLAP_CONTEXT_SCAN_LIMIT
    })
    for (const id of getOverlapContextFitnessFileIds({
      actorId,
      fitnessFileId: item.fitnessFile.id,
      activityStartTime: item.startTimeMs,
      activityDurationSeconds: item.totalDurationSeconds,
      files: candidates
    })) {
      if (!knownFitnessFileIds.has(id)) contextIds.add(id)
    }
  }
  if (contextIds.size === 0) return

  const contextFiles = await database.getFitnessFilesByIds({
    fitnessFileIds: [...contextIds]
  })
  for (const fitnessFile of contextFiles) {
    if (fitnessFile.actorId !== actorId || !fitnessFile.statusId) continue
    const parsed = buildParsedFileFromStoredActivity({
      fitnessFile,
      source: 'overlap'
    })
    if (parsed) parsedFiles.push(parsed)
  }
}

const markImportFileFailed = async (
  database: Database,
  fitnessFileId: string,
  importError: string
) => {
  // Both writes target `importError` on the same row, so they must agree on the
  // value — otherwise whichever lands last decides the reason.
  await Promise.all([
    database.updateFitnessFileImportStatus(
      fitnessFileId,
      'failed',
      importError
    ),
    database.updateFitnessFileProcessingStatus(
      fitnessFileId,
      'failed',
      importError
    )
  ])
}

const createLocalOnlyFitnessStatus = async ({
  actor,
  createdAt,
  visibility,
  createdUnsent,
  database
}: {
  actor: Actor
  createdAt: number
  visibility: MastodonVisibility
  createdUnsent: boolean
  database: Database
}) => {
  const mentions: Mention[] = []
  // Processing and fitness detail links need a backing status. A moved
  // account keeps that owner-readable record without publishing it to anyone.
  const moved = isMovedActor(actor)
  const to = moved ? [] : statusRecipientsTo(actor, mentions, null, visibility)
  const cc = moved ? [] : statusRecipientsCC(actor, mentions, null, visibility)
  // Minted from the resolved createdAt — the activity's start time for a
  // historical import, the moment of import when the caller asked for that — so
  // the URI tail always sorts with the post, matching the createdAt passed to
  // database.createNote below.
  const postId = generatePublicId(createdAt)
  const statusId = getLocalStatusId({ actorId: actor.id, statusId: postId })

  const createdStatus = await database.createNote({
    id: statusId,
    url: `https://${actor.domain}/${getMention(actor)}/${postId}`,
    publicId: postId,
    actorId: actor.id,
    text: '',
    summary: null,
    to,
    cc,
    reply: '',
    createdAt,
    // The marker that separates this hidden record from an ordinary `direct`
    // status (which also has no recipients): it is what later imports isolate
    // on, so it must be recorded rather than inferred from the recipients.
    createdWhileMoved: moved,
    createdUnsent
  })

  if (!moved) {
    await addStatusToTimelines(database, createdStatus)
  }

  return createdStatus
}

export interface ImportedFitnessGroup {
  statusId: string
  statusCreated: boolean
  primaryFitnessFileId: string
  // The PROCESS_FITNESS_FILE_JOB message this group needs, with
  // publishSendNote/notifyOnComplete already resolved against the existing
  // status. Null when the group's primary file is not among this run's targets
  // — a merge into a sibling's post, which must not reprocess it.
  processJob: JobMessage | null
}

export interface ImportFitnessFilesOptions {
  // Return each group's PROCESS_FITNESS_FILE_JOB instead of publishing it, so
  // the caller can publish once the status content is complete.
  //
  // Deliberately an option of this function rather than a JobData field: a
  // queued caller never sees the return value, so deferring there would drop
  // the process job entirely. Only the inline Strava caller sets it.
  deferProcessJobPublishes?: boolean
}

export type ImportFitnessFilesData = z.input<typeof JobData>

export const importFitnessFiles = async (
  database: Database,
  data: ImportFitnessFilesData,
  options: ImportFitnessFilesOptions = {}
): Promise<ImportedFitnessGroup[]> => {
  const {
    actorId,
    batchId,
    fitnessFileIds,
    overlapFitnessFileIds,
    visibility,
    notifyOnComplete,
    publishSendNote,
    postAtImportTime,
    preferRicherPrimary,
    replacePrimaryFileId,
    preserveExistingMapOnRetry,
    expectedExistingStatusId,
    matchExistingPosts
  } = JobData.parse(data)

  const importedGroups: ImportedFitnessGroup[] = []

  const actor = await database.getActorFromId({ id: actorId })
  if (!actor) {
    logger.error({
      message: ACTOR_NOT_FOUND_IMPORT_ERROR,
      actorId,
      batchId
    })

    await Promise.all([
      database.updateFitnessFilesImportStatus({
        fitnessFileIds,
        importStatus: 'failed',
        importError: ACTOR_NOT_FOUND_IMPORT_ERROR
      }),
      database.updateFitnessFilesProcessingStatus({
        fitnessFileIds,
        processingStatus: 'failed'
      })
    ])

    return importedGroups
  }

  const parsedFiles: ParsedImportFile[] = []
  const targetFitnessFileIdSet = new Set(fitnessFileIds)
  const allFitnessFileIds = Array.from(
    new Set([...fitnessFileIds, ...overlapFitnessFileIds])
  )
  const fitnessFiles = await database.getFitnessFilesByIds({
    fitnessFileIds: allFitnessFileIds
  })
  const fitnessFileById = new Map(
    fitnessFiles.map((fitnessFile) => [fitnessFile.id, fitnessFile])
  )

  for (const fitnessFileId of allFitnessFileIds) {
    const fitnessFile = fitnessFileById.get(fitnessFileId)
    const isTargetFile = targetFitnessFileIdSet.has(fitnessFileId)

    if (!fitnessFile) {
      logger.warn({
        message: MISSING_FITNESS_FILE_IMPORT_ERROR,
        fitnessFileId,
        actorId,
        batchId
      })

      if (isTargetFile) {
        await markImportFileFailed(
          database,
          fitnessFileId,
          MISSING_FITNESS_FILE_IMPORT_ERROR
        )
      }

      continue
    }

    if (fitnessFile.actorId !== actorId) {
      if (isTargetFile) {
        await markImportFileFailed(
          database,
          fitnessFile.id,
          'Fitness file does not belong to actor'
        )
      }
      continue
    }

    if (!isTargetFile) {
      const parsedFromStoredActivity = buildParsedFileFromStoredActivity({
        fitnessFile,
        source: 'overlap'
      })

      if (parsedFromStoredActivity) {
        parsedFiles.push(parsedFromStoredActivity)
      }

      continue
    }

    try {
      const buffer = await getFitnessFileBuffer(
        database,
        fitnessFile.id,
        fitnessFile
      )
      if (!isParseableFitnessFileType(fitnessFile.fileType)) {
        throw new Error(
          `Unsupported fitness file type for activity parsing: ${fitnessFile.fileType}`
        )
      }
      const activityData = await parseFitnessFile({
        fileType: fitnessFile.fileType,
        buffer
      })

      const keepPreviousMap =
        preserveExistingMapOnRetry &&
        fitnessFile.isPrimary &&
        Boolean(fitnessFile.statusId) &&
        Boolean(fitnessFile.mapImagePath || fitnessFile.mapImageEmailPath)
      if (!keepPreviousMap) {
        // A non-primary target will not reach the processing job, so it must
        // release any email-map copy when reparsed. The opt-in primary retry
        // leaves both pointers intact for processFitnessFileJob to replace.
        await deleteEmailMapImage({
          database,
          fitnessFileId: fitnessFile.id,
          mapImageEmailPath: fitnessFile.mapImageEmailPath
        })
      }

      await database.updateFitnessFileActivityData(fitnessFile.id, {
        totalDistanceMeters: activityData.totalDistanceMeters,
        totalDurationSeconds: activityData.totalDurationSeconds,
        movingTimeSeconds: activityData.movingTimeSeconds ?? null,
        elevationGainMeters: activityData.elevationGainMeters,
        activityType: activityData.activityType,
        activityStartTime: activityData.startTime ?? null,
        avgPower: activityData.avgPower ?? null,
        maxPower: activityData.maxPower ?? null,
        avgHeartRate: activityData.avgHeartRate ?? null,
        maxHeartRate: activityData.maxHeartRate ?? null,
        totalWorkKj: activityData.totalWorkKj ?? null,
        elevationSeries: activityData.elevationSeries ?? null,
        ...(keepPreviousMap
          ? {}
          : {
              hasMapData: false,
              mapImagePath: null,
              mapImageEmailPath: null
            }),
        // The map is being redone from scratch, so a reason recorded for the
        // previous one is stale. Left behind it would keep the status looking
        // retriable forever — including on a file that ends up non-primary
        // and is never supposed to own a map at all. An owed Update stays.
        mapError: owesRouteMapUpdate(fitnessFile.mapError)
          ? ROUTE_MAP_UPDATE_ERROR
          : null,
        ...(activityData.deviceManufacturer !== undefined
          ? { deviceManufacturer: activityData.deviceManufacturer }
          : {}),
        ...(activityData.deviceName !== undefined
          ? { deviceName: activityData.deviceName }
          : {})
      })

      await linkFitnessFileDeviceGear({
        database,
        actorId,
        fitnessFileId: fitnessFile.id,
        deviceName: activityData.deviceName ?? fitnessFile.deviceName,
        deviceManufacturer:
          activityData.deviceManufacturer ?? fitnessFile.deviceManufacturer
      })

      parsedFiles.push({
        fitnessFile,
        totalDurationSeconds: activityData.totalDurationSeconds,
        source: 'target',
        hasCoordinates: activityData.coordinates.length >= 2,
        deviceName: activityData.deviceName ?? fitnessFile.deviceName ?? null,
        deviceManufacturer:
          activityData.deviceManufacturer ??
          fitnessFile.deviceManufacturer ??
          null,
        ...(activityData.startTime
          ? { startTimeMs: activityData.startTime.getTime() }
          : null)
      })
    } catch (error) {
      const errorMessage = toImportErrorMessage(error)

      logger.warn({
        message: 'Failed to parse fitness file during import',
        fitnessFileId,
        actorId,
        batchId,
        error: errorMessage
      })

      await markImportFileFailed(database, fitnessFile.id, errorMessage)
    }
  }

  if (!parsedFiles.some((item) => item.source === 'target')) {
    return importedGroups
  }

  if (matchExistingPosts) {
    await addExistingPostContext({
      database,
      actorId,
      parsedFiles,
      knownFitnessFileIds: new Set(allFitnessFileIds)
    })
    const duplicates = parsedFiles.filter(
      (item) =>
        item.source === 'target' &&
        parsedFiles.some(
          (other) =>
            other.source === 'overlap' &&
            Boolean(other.fitnessFile.statusId) &&
            isSameParsedRecording(item, other)
        )
    )
    for (const duplicate of duplicates) {
      await markImportFileFailed(
        database,
        duplicate.fitnessFile.id,
        DUPLICATE_RECORDING_IMPORT_ERROR
      )
      parsedFiles.splice(parsedFiles.indexOf(duplicate), 1)
    }
    if (!parsedFiles.some((item) => item.source === 'target')) {
      return importedGroups
    }
  }

  // Reprocessing preserves a file's status, but a new recording cannot cross
  // the move boundary in either direction. A status created while moved is
  // marked `createdWhileMoved` and stays a hidden local-only record after the
  // redirect is cleared, so a new import needs its own published status. The
  // rule (including the moved-now side) lives in isIsolatedFromFitnessImport.
  // A revision of an already-imported workout (Wahoo resending edited FIT
  // bytes) is not a new recording: it names the status it must land on
  // (expectedExistingStatusId) or the file whose status it replaces
  // (replacePrimaryFileId), and that status is exempt from isolation so the
  // revision stays on it across the move boundary.
  const isolatedStatusIds = new Set<string>()
  const moved = isMovedActor(actor)
  const revisionStatusIds = new Set(
    [
      expectedExistingStatusId,
      replacePrimaryFileId
        ? fitnessFileById.get(replacePrimaryFileId)?.statusId
        : undefined
    ].filter((id): id is string => Boolean(id))
  )
  const statusIds = new Set(
    parsedFiles
      .map((item) => item.fitnessFile.statusId)
      .filter((id): id is string => Boolean(id))
  )
  for (const statusId of statusIds) {
    if (revisionStatusIds.has(statusId)) continue
    const status = await database.getStatus({
      statusId,
      withReplies: false
    })
    if (!status) continue
    if (isIsolatedFromFitnessImport({ moved, status })) {
      isolatedStatusIds.add(status.id)
    }
  }
  const groups = [
    ...groupFilesByOverlap(
      parsedFiles.filter(
        (item) => !isolatedStatusIds.has(item.fitnessFile.statusId ?? '')
      )
    ).flatMap((group) => splitGroupByExistingStatus(group, revisionStatusIds)),
    ...Array.from(isolatedStatusIds, (statusId) =>
      parsedFiles.filter((item) => item.fitnessFile.statusId === statusId)
    )
  ]

  for (const group of groups) {
    const orderedGroup = sortFilesByActivityStart(group)
    const orderedTargetGroup = sortFilesByActivityStart(
      group.filter((item) => item.source === 'target')
    )

    if (orderedTargetGroup.length === 0) {
      continue
    }

    const targetFitnessFileIds = orderedTargetGroup.map(
      (item) => item.fitnessFile.id
    )
    const primaryTargetFile = selectPrimaryTargetFile(orderedTargetGroup)
    const earliestTargetFile = orderedTargetGroup[0]
    // Read at the point of creation rather than once at the top of the run:
    // this function downloads and parses every file first, which for a batch of
    // FIT files is not instant, and the stamp is meant to be when the activity
    // was posted.
    const createdAt = postAtImportTime
      ? Date.now()
      : (earliestTargetFile.startTimeMs ??
        earliestTargetFile.fitnessFile.createdAt)
    let createdStatusId: string | null = null

    try {
      // Every group holds at most one existing status by now: an isolated
      // status is its own group, and splitGroupByExistingStatus gives each
      // post that an overlap group reaches its own group, sending the files
      // with no post yet to the one they overlap most (or to a revision's own
      // status — the moved-account isolation above can leave that status
      // overlapping another one, a pre-move post plus a hidden moved-time
      // record of the same ride).
      const existingStatusId =
        orderedGroup.find((item) => item.fitnessFile.statusId)?.fitnessFile
          .statusId ?? null

      const existingStatus = existingStatusId
        ? await database.getStatus({
            statusId: existingStatusId,
            withReplies: false
          })
        : null

      if (
        expectedExistingStatusId &&
        existingStatus?.id !== expectedExistingStatusId
      ) {
        throw new Error('Previously imported fitness status was deleted')
      }

      // The post's primary may be outside this group: the overlap context
      // only reaches files near the new recording, so a long primary that
      // started well before it can be missing. Read it from the post then,
      // or the new file would become a second primary.
      const existingPrimaryFileId =
        existingStatus &&
        (orderedGroup.find(
          (item) =>
            item.fitnessFile.statusId === existingStatus.id &&
            item.fitnessFile.isPrimary
        )?.fitnessFile.id ??
          (
            await database.getFitnessFilesByStatus({
              statusId: existingStatus.id
            })
          ).find((file) => file.isPrimary)?.id)

      const existingPrimaryFile = orderedGroup.find(
        (item) => item.fitnessFile.id === existingPrimaryFileId
      )
      const promoteTarget =
        existingPrimaryFile &&
        (existingPrimaryFileId === replacePrimaryFileId ||
          (preferRicherPrimary &&
            primaryQuality(primaryTargetFile) >
              primaryQuality(existingPrimaryFile)))

      const status =
        existingStatus ??
        (await createLocalOnlyFitnessStatus({
          actor,
          createdAt,
          visibility,
          createdUnsent: !publishSendNote || moved,
          database
        }))
      if (!existingStatus) {
        createdStatusId = status.id
      }

      const primaryFitnessFileId =
        existingPrimaryFileId && !promoteTarget
          ? existingPrimaryFileId
          : primaryTargetFile.fitnessFile.id

      if (promoteTarget && existingPrimaryFile) {
        const previous = existingPrimaryFile.fitnessFile
        const next = primaryTargetFile.fitnessFile
        if (previous.gearId && !next.gearId) {
          await database.assignFitnessFileGearIfUnset({
            fitnessFileId: next.id,
            actorId,
            gearId: previous.gearId
          })
        }
        if (previous.mapImagePath || previous.mapImageEmailPath) {
          // The processing job replaces only the map pointed to by the file it
          // receives. Move the generated-map pointer to the promoted file so
          // a failed render preserves the old map and a successful render
          // removes it. Other status attachments are never touched.
          await database.updateFitnessFileActivityData(next.id, {
            hasMapData: previous.hasMapData ?? false,
            mapImagePath: previous.mapImagePath ?? null,
            mapImageEmailPath: previous.mapImageEmailPath ?? null
          })
          await database.updateFitnessFileActivityData(previous.id, {
            hasMapData: false,
            mapImagePath: null,
            mapImageEmailPath: null
          })
        }
      }

      await database.assignFitnessFilesToImportedStatus({
        fitnessFileIds: targetFitnessFileIds,
        primaryFitnessFileId,
        statusId: status.id
      })

      if (promoteTarget && existingPrimaryFileId) {
        await database.updateFitnessFilePrimary(existingPrimaryFileId, false)
      }

      const processJob = targetFitnessFileIds.includes(primaryFitnessFileId)
        ? {
            id: getHashFromString(
              `${status.id}:${primaryFitnessFileId}:process-fitness`
            ),
            name: PROCESS_FITNESS_FILE_JOB_NAME,
            data: {
              actorId,
              statusId: status.id,
              fitnessFileId: primaryFitnessFileId,
              // Both conditions, for the same reason as notifyOnComplete
              // below: the Create has to go out exactly once, and only for a
              // status this run created. Retries and the recovery scripts
              // re-run over statuses that are already live, whose Create (if
              // there was one) has already been delivered.
              publishSendNote:
                publishSendNote && !existingStatus && !isMovedActor(actor),
              // Both conditions: the caller has to be one that emails at all,
              // AND this has to be a genuine first import rather than a
              // reprocess of a status that already exists.
              notifyOnComplete:
                notifyOnComplete && !existingStatus && !isMovedActor(actor)
            }
          }
        : null

      if (processJob && !options.deferProcessJobPublishes) {
        await getQueue().publish(processJob)
      }

      importedGroups.push({
        statusId: status.id,
        statusCreated: !existingStatus,
        primaryFitnessFileId,
        processJob
      })
    } catch (error) {
      // Must not be `(error as Error).message`: this block covers the queue
      // publish, and a non-Error rejection would make the reason `undefined`,
      // which updateFitnessFileImportStatus writes as NULL — wiping any prior
      // reason and leaving the file `failed` with no explanation.
      const errorMessage = toImportErrorMessage(error)

      logger.error({
        message: 'Failed to create local status for imported fitness files',
        actorId,
        batchId,
        fitnessFileIds: targetFitnessFileIds,
        error: errorMessage,
        err: toLoggableError(error)
      })

      await Promise.all(
        orderedTargetGroup.map((item) =>
          markImportFileFailed(database, item.fitnessFile.id, errorMessage)
        )
      )

      if (createdStatusId) {
        try {
          await database.deleteStatus({ statusId: createdStatusId })
        } catch (cleanupError) {
          logger.error({
            message: 'Failed to cleanup local status after import failure',
            actorId,
            batchId,
            statusId: createdStatusId,
            err: toLoggableError(cleanupError)
          })
        }
      }
    }
  }

  return importedGroups
}

export const importFitnessFilesJob = createJobHandle(
  IMPORT_FITNESS_FILES_JOB_NAME,
  async (database, message) => {
    // JobData.parse inside still validates the shape; the cast only restores
    // compile-time checking for the direct caller, which passes a literal.
    const data = message.data as ImportFitnessFilesData
    if (!data.matchExistingPosts) {
      await importFitnessFiles(database, data)
      return
    }
    // Joining existing posts is the same critical section the Strava and
    // Wahoo imports and "Make primary" hold the actor's import lock for: two
    // runs scanning for a post before either has joined one would each make
    // their own.
    await withImportLock(
      database,
      `fitness-import:${data.actorId}`,
      () => importFitnessFiles(database, data),
      // Like Strava and Wahoo: a run that can't get the lock fails rather
      // than scanning for posts unlocked. A durable queue retries it; with an
      // inline queue the upload answers 409 and is rolled back.
      { failOnTimeout: true, ttlMs: 5 * 60 * 1000 }
    )
  }
)
