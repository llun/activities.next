import { NextRequest } from 'next/server'

import { getConfig } from '@/lib/config'
import { DEFAULT_FITNESS_MAX_FILE_SIZE } from '@/lib/config/fitnessStorage'
import {
  UNREADABLE_RECORDING,
  addRecordingToStatus
} from '@/lib/services/fitness-files/addRecording'
import { QuotaExceededError } from '@/lib/services/fitness-files/errors'
import {
  ImportLockTimeoutError,
  withImportLock
} from '@/lib/services/fitness-files/importLock'
import { getStatusFitnessFiles } from '@/lib/services/fitness-files/statusFitnessFiles'
import {
  FILE_SIZE_ERROR_MESSAGE,
  FitnessFileSchema
} from '@/lib/services/fitness-files/types'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { describeStorageFull } from '@/lib/services/medias/quota'
import { logger } from '@/lib/utils/logger'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const IMPORT_BUSY_MESSAGE =
  'Another import is updating this activity. Try again in a moment.'

const errorResponse = (
  req: NextRequest,
  status:
    | typeof HTTP_STATUS.CONFLICT
    | typeof HTTP_STATUS.UNPROCESSABLE_ENTITY
    | typeof HTTP_STATUS.PAYLOAD_TOO_LARGE,
  error: string,
  description?: string
) =>
  apiResponse({
    req,
    allowedMethods: [],
    // Mastodon's Error entity: `error`, and `error_description` for the why.
    data: description ? { error, error_description: description } : { error },
    responseStatusCode: status
  })

/**
 * Adds a recording to one of the owner's activity posts: the activity page's
 * "Add recording". Multipart form with `statusId` and `file`. Owner only.
 *
 * - `400` without a `statusId` or a `file`.
 * - `404` for a missing status, someone else's, or a post with no recording:
 *   every rejection looks alike.
 * - `422` with `{ error, error_description }` when the file is refused: it
 *   is too large or cannot be read, it does not overlap the activity by the importers' rule
 *   (80% of the shorter recording), or the activity already has it. Nothing is
 *   stored.
 * - `413` when it would exceed the storage quota.
 * - `409` when another import held the actor's import lock for the whole wait.
 * - `200` with the new recording, as `GET /api/v1/fitness-files/by-status`
 *   lists it. It joins as a secondary recording: the post's primary, its map,
 *   text and visibility do not change, so nothing is federated. (A post left
 *   with no primary, after its primary file was deleted, takes it as primary,
 *   and other servers are told about its map.)
 */
export const POST = traceApiRoute(
  'addFitnessRecording',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context

    let formData: FormData
    try {
      formData = await req.formData()
    } catch {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }
    const statusId = formData.get('statusId')
    const file = formData.get('file')
    if (typeof statusId !== 'string' || !statusId || !(file instanceof File)) {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }
    const fileCheck = FitnessFileSchema.safeParse(file)
    if (!fileCheck.success) {
      const tooLarge = fileCheck.error.issues.some(
        (issue) => issue.message === FILE_SIZE_ERROR_MESSAGE
      )
      const maxFileSize =
        getConfig().fitnessStorage?.maxFileSize ?? DEFAULT_FITNESS_MAX_FILE_SIZE
      return tooLarge
        ? errorResponse(
            req,
            HTTP_STATUS.UNPROCESSABLE_ENTITY,
            'This file is too large',
            `Choose a recording of ${Math.floor(maxFileSize / (1024 * 1024))} MB or less.`
          )
        : errorResponse(
            req,
            HTTP_STATUS.UNPROCESSABLE_ENTITY,
            UNREADABLE_RECORDING.error,
            UNREADABLE_RECORDING.description
          )
    }

    try {
      const outcome = await withImportLock(
        database,
        `fitness-import:${currentActor.id}`,
        () =>
          addRecordingToStatus({
            database,
            actor: currentActor,
            statusId,
            file
          }),
        { failOnTimeout: true, ttlMs: 5 * 60 * 1000 }
      )

      if (outcome.result === 'not_found') {
        return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
      }
      if (outcome.result === 'refused') {
        return errorResponse(
          req,
          HTTP_STATUS.UNPROCESSABLE_ENTITY,
          outcome.error,
          outcome.description
        )
      }

      const files = await getStatusFitnessFiles(database, outcome.statusId)
      const added = files.find((item) => item.id === outcome.fitnessFileId)
      if (!added) {
        // It is stored and on the post, so this is still a success; the page
        // shows it fully on its next load.
        logger.error({
          message: 'Added recording missing from its post on read-back',
          statusId: outcome.statusId,
          fitnessFileId: outcome.fitnessFileId
        })
      }
      return apiResponse({
        req,
        allowedMethods: [],
        data: added ?? { id: outcome.fitnessFileId },
        responseStatusCode: 200
      })
    } catch (error) {
      if (error instanceof ImportLockTimeoutError) {
        return errorResponse(req, HTTP_STATUS.CONFLICT, IMPORT_BUSY_MESSAGE)
      }
      if (error instanceof QuotaExceededError) {
        return errorResponse(
          req,
          HTTP_STATUS.PAYLOAD_TOO_LARGE,
          await describeStorageFull(database, currentActor)
        )
      }
      logger.error({
        message: 'Error adding a recording to an activity',
        statusId,
        actorId: currentActor.id,
        err: toLoggableError(error)
      })
      return apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }
  })
)
