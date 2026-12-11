import { z } from 'zod'

import {
  ACTOR_IMPORT_BUSY_MESSAGE,
  ImportLockTimeoutError
} from '@/lib/services/fitness-files/importLock'
import {
  isRetriableFitnessFile,
  retryFitnessImportBatch
} from '@/lib/services/fitness-files/retryImports'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { getStravaArchiveSourceBatchId } from '@/lib/services/strava/archiveImport'
import { FitnessFile } from '@/lib/types/database/fitnessFile'
import { StravaArchiveImport } from '@/lib/types/database/stravaArchiveImport'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_400,
  ERROR_404,
  ERROR_500,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

interface Params {
  batchId: string
}

const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.GET,
  HttpMethod.enum.POST
]
const Visibility = z.enum(['public', 'unlisted', 'private', 'direct'])

type BatchStatus = 'pending' | 'completed' | 'failed' | 'partially_failed'

type BatchFileState = 'pending' | 'completed' | 'failed'

const STRAVA_ARCHIVE_BATCH_PREFIX = 'strava-archive:'

const getArchiveSourceBatchId = (batchId: string): string | null => {
  if (!batchId.startsWith(STRAVA_ARCHIVE_BATCH_PREFIX)) {
    return null
  }

  const archiveId = batchId.slice(STRAVA_ARCHIVE_BATCH_PREFIX.length)
  if (archiveId.length === 0) {
    return null
  }

  return getStravaArchiveSourceBatchId(archiveId)
}

const getBatchFileState = (file: FitnessFile): BatchFileState => {
  const importStatus = file.importStatus ?? 'pending'
  const processingStatus = file.processingStatus ?? 'pending'

  if (importStatus === 'failed' || processingStatus === 'failed') {
    return 'failed'
  }

  if (
    importStatus === 'pending' ||
    processingStatus === 'pending' ||
    processingStatus === 'processing'
  ) {
    return 'pending'
  }

  return 'completed'
}

const summarizeBatch = (files: FitnessFile[]) => {
  const total = files.length
  const fileStates = files.map(getBatchFileState)
  const pending = fileStates.filter((state) => state === 'pending').length
  const completed = fileStates.filter((state) => state === 'completed').length
  const failed = fileStates.filter((state) => state === 'failed').length
  // What "Retry failed" would retry: a failed file other than a recording
  // refused as one its post already has, which is never retried.
  const retriable = files.filter(
    (file, index) =>
      fileStates[index] === 'failed' && isRetriableFitnessFile(file)
  ).length

  let status: BatchStatus = 'completed'
  if (pending > 0) {
    status = 'pending'
  } else if (failed > 0 && completed > 0) {
    status = 'partially_failed'
  } else if (failed > 0 && completed === 0) {
    status = 'failed'
  }

  return {
    status,
    total,
    pending,
    completed,
    failed,
    retriable
  }
}

const getSingleBatchActorId = (files: FitnessFile[]): string | null => {
  const actorIds = Array.from(new Set(files.map((item) => item.actorId)))
  if (actorIds.length !== 1) {
    return null
  }
  return actorIds[0] ?? null
}

type AccountActorLookupDatabase = {
  getActorsForAccount: (params: {
    accountId: string
  }) => Promise<Array<{ id: string }>>
}

const isActorOwnedByCurrentAccount = async ({
  actorId,
  currentActorId,
  currentAccountId,
  database
}: {
  actorId: string
  currentActorId: string
  currentAccountId?: string
  database: AccountActorLookupDatabase
}): Promise<boolean> => {
  if (actorId === currentActorId) {
    return true
  }

  if (!currentAccountId) {
    return false
  }

  const accountActors = await database.getActorsForAccount({
    accountId: currentAccountId
  })

  return accountActors.some((actor) => actor.id === actorId)
}

const isBatchOwnedByCurrentAccount = async ({
  files,
  currentActorId,
  currentAccountId,
  database
}: {
  files: FitnessFile[]
  currentActorId: string
  currentAccountId?: string
  database: AccountActorLookupDatabase
}): Promise<boolean> => {
  const batchActorId = getSingleBatchActorId(files)
  if (!batchActorId) {
    return false
  }

  return isActorOwnedByCurrentAccount({
    actorId: batchActorId,
    currentActorId,
    currentAccountId,
    database
  })
}

const summarizeArchiveImport = (
  archiveImport: StravaArchiveImport
): {
  status: BatchStatus
  total: number
  pending: number
  completed: number
  failed: number
} => {
  const completed = archiveImport.completedActivitiesCount
  const failed = archiveImport.failedActivitiesCount
  const total = Math.max(
    archiveImport.totalActivitiesCount ??
      completed + failed + archiveImport.pendingMediaActivities.length,
    completed + failed
  )
  const pending =
    archiveImport.status === 'importing'
      ? Math.max(total - completed - failed, 1)
      : Math.max(total - completed - failed, 0)

  if (archiveImport.status === 'importing' || pending > 0) {
    return {
      status: 'pending',
      total,
      pending,
      completed,
      failed
    }
  }

  if (archiveImport.status === 'completed') {
    return {
      status: failed > 0 ? 'partially_failed' : 'completed',
      total,
      pending: 0,
      completed,
      failed
    }
  }

  return {
    status: completed > 0 ? 'partially_failed' : 'failed',
    total,
    pending: 0,
    completed,
    failed
  }
}

const summarizeWithArchiveImport = ({
  filesSummary,
  archiveSummary
}: {
  filesSummary: ReturnType<typeof summarizeBatch>
  archiveSummary: ReturnType<typeof summarizeArchiveImport>
}): ReturnType<typeof summarizeArchiveImport> => {
  const total = Math.max(filesSummary.total, archiveSummary.total)
  const completed = Math.max(filesSummary.completed, archiveSummary.completed)
  const failed = Math.max(filesSummary.failed, archiveSummary.failed)
  const pending = Math.max(
    filesSummary.pending,
    archiveSummary.pending,
    Math.max(total - completed - failed, 0)
  )

  let status: BatchStatus = 'completed'
  if (archiveSummary.status === 'pending' || pending > 0) {
    status = 'pending'
  } else if (failed > 0 && completed > 0) {
    status = 'partially_failed'
  } else if (failed > 0) {
    status = 'failed'
  }

  return {
    status,
    total,
    pending,
    completed,
    failed
  }
}

/**
 * The posts this batch's files joined rather than created ("Add to a matching
 * post"): such a post keeps its own primary recording, so none of this batch's
 * files on it is the primary. Read from the batch's own rows, with no extra
 * query; making one of them primary later clears the mark.
 */
const getJoinedExistingStatusIds = (files: FitnessFile[]): Set<string> => {
  const createdHere = new Set(
    files.filter((file) => file.isPrimary).map((file) => file.statusId)
  )
  return new Set(
    files
      .map((file) => file.statusId)
      .filter(
        (id): id is string => typeof id === 'string' && !createdHere.has(id)
      )
  )
}

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const GET = traceApiRoute(
  'getFitnessImportBatch',
  AuthenticatedGuard<Params>(async (req, context) => {
    const { batchId } = (await context.params) ?? { batchId: undefined }
    const { currentActor, database } = context

    if (!batchId) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const archiveImport =
      batchId.startsWith(STRAVA_ARCHIVE_BATCH_PREFIX) &&
      batchId.length > STRAVA_ARCHIVE_BATCH_PREFIX.length
        ? await database.getStravaArchiveImportByBatchId({
            batchId
          })
        : null

    if (archiveImport) {
      const hasArchiveAccess = await isActorOwnedByCurrentAccount({
        actorId: archiveImport.actorId,
        currentActorId: currentActor.id,
        currentAccountId: currentActor.account?.id,
        database
      })
      if (!hasArchiveAccess) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }
    }

    let files = await database.getFitnessFilesByBatchId({ batchId })
    if (files.length === 0) {
      const archiveSourceBatchId = getArchiveSourceBatchId(batchId)
      if (archiveSourceBatchId) {
        files = await database.getFitnessFilesByBatchId({
          batchId: archiveSourceBatchId
        })
      }
    }
    if (files.length === 0) {
      if (!archiveImport) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }

      const summary = summarizeArchiveImport(archiveImport)

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: {
          batchId,
          status: summary.status,
          summary: {
            total: summary.total,
            pending: summary.pending,
            completed: summary.completed,
            failed: summary.failed
          },
          files: []
        }
      })
    }

    const hasAccess = await isBatchOwnedByCurrentAccount({
      files,
      currentActorId: currentActor.id,
      currentAccountId: currentActor.account?.id,
      database
    })
    if (!hasAccess) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_404,
        responseStatusCode: 404
      })
    }

    const joinedStatusIds = getJoinedExistingStatusIds(files)
    const fileSummary = summarizeBatch(files)
    const summary =
      archiveImport && archiveImport.batchId === batchId
        ? summarizeWithArchiveImport({
            filesSummary: fileSummary,
            archiveSummary: summarizeArchiveImport(archiveImport)
          })
        : fileSummary

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: {
        batchId,
        status: summary.status,
        summary: {
          total: summary.total,
          pending: summary.pending,
          completed: summary.completed,
          failed: summary.failed,
          retriable: fileSummary.retriable
        },
        files: files.map((item) => ({
          id: item.id,
          actorId: item.actorId,
          fileName: item.fileName,
          fileType: item.fileType,
          statusId: item.statusId ?? null,
          isPrimary: item.isPrimary ?? true,
          importStatus: item.importStatus ?? 'pending',
          importError: item.importError ?? null,
          activityStartTime: item.activityStartTime ?? null,
          processingStatus: item.processingStatus ?? 'pending',
          joinedExistingPost: Boolean(
            item.statusId && joinedStatusIds.has(item.statusId)
          )
        }))
      }
    })
  })
)

export const POST = traceApiRoute(
  'retryFitnessImportBatch',
  AuthenticatedGuard<Params>(async (req, context) => {
    const { batchId } = (await context.params) ?? { batchId: undefined }
    const { currentActor, database } = context

    if (!batchId) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const files = await database.getFitnessFilesByBatchId({ batchId })
    if (files.length === 0) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_404,
        responseStatusCode: 404
      })
    }

    const batchActorId = getSingleBatchActorId(files)
    if (!batchActorId) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_404,
        responseStatusCode: 404
      })
    }

    const hasAccess = await isBatchOwnedByCurrentAccount({
      files,
      currentActorId: currentActor.id,
      currentAccountId: currentActor.account?.id,
      database
    })
    if (!hasAccess) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_404,
        responseStatusCode: 404
      })
    }

    const parsed = (await req.json().catch(() => ({}))) as {
      visibility?: string
      generationId?: string
      generation_id?: string
      matchExistingPosts?: unknown
    }
    const visibility = parsed.visibility ?? 'public'

    const visibilityParsed = Visibility.safeParse(visibility)
    if (!visibilityParsed.success) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const generationId =
      parsed.generationId ?? parsed.generation_id ?? crypto.randomUUID()

    try {
      const { retried } = await retryFitnessImportBatch({
        database,
        batchId,
        batchActorId,
        files,
        visibility: visibilityParsed.data,
        generationId,
        matchExistingPosts: parsed.matchExistingPosts === true
      })

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: {
          batchId,
          retried
        }
      })
    } catch (error) {
      // Only with an inline queue: a matching retry runs here, under the
      // actor's import lock, and another import held it for the whole wait.
      // retryFitnessImportBatch's rollback has put the retried files back (a
      // stuck one Failed with the lock error, a stuck map retry completed), so
      // the retry can be resent.
      if (error instanceof ImportLockTimeoutError) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: { error: ACTOR_IMPORT_BUSY_MESSAGE },
          responseStatusCode: 409
        })
      }
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_500,
        responseStatusCode: 500
      })
    }
  })
)
