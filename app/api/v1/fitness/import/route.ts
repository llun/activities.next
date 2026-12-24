import crypto from 'crypto'
import { NextRequest } from 'next/server'
import { z } from 'zod'

import { IMPORT_FITNESS_FILES_JOB_NAME } from '@/lib/jobs/names'
import {
  deleteFitnessFile,
  saveFitnessFile
} from '@/lib/services/fitness-files'
import { QuotaExceededError } from '@/lib/services/fitness-files/errors'
import {
  ACTOR_IMPORT_BUSY_MESSAGE,
  ImportLockTimeoutError
} from '@/lib/services/fitness-files/importLock'
import { FitnessFileSchema } from '@/lib/services/fitness-files/types'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { describeStorageFull } from '@/lib/services/medias/quota'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  ERROR_500,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]
const Visibility = z.enum(['public', 'unlisted', 'private', 'direct'])

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const POST = traceApiRoute(
  'importFitnessFiles',
  AuthenticatedGuard(async (req: NextRequest, context) => {
    const { database, currentActor } = context
    let batchId: string | null = null
    let batchQueued = false
    const uploadedFileIds: string[] = []

    try {
      const formData = await req.formData()
      const visibilityValue = String(formData.get('visibility') ?? 'public')
      const visibilityParsed = Visibility.safeParse(visibilityValue)

      if (!visibilityParsed.success) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }

      // The "Add to a matching post" box. Anything but "true" is the default,
      // a new post per activity, so an older client keeps today's behaviour.
      const matchExistingPosts = formData.get('matchExistingPosts') === 'true'

      const filesRaw = formData.getAll('files')
      const files = filesRaw.filter(
        (item): item is File => item instanceof File
      )

      if (files.length === 0 || files.length !== filesRaw.length) {
        logger.warn({
          message: 'Invalid fitness import request, missing files',
          actorId: currentActor.id
        })
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }

      const invalidFile = files.find(
        (file) => !FitnessFileSchema.safeParse(file).success
      )
      if (invalidFile) {
        logger.warn({
          message: 'Invalid fitness file in import batch',
          actorId: currentActor.id,
          fileName: invalidFile.name
        })
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }

      batchId = crypto.randomUUID()
      for (const file of files) {
        const uploadedFile = await saveFitnessFile(database, currentActor, {
          file,
          importBatchId: batchId
        })
        if (!uploadedFile) {
          throw new Error('Failed to save one or more fitness files for import')
        }
        uploadedFileIds.push(uploadedFile.id)
      }

      await getQueue().publish({
        id: getHashFromString(`${currentActor.id}:fitness-import:${batchId}`),
        name: IMPORT_FITNESS_FILES_JOB_NAME,
        data: {
          actorId: currentActor.id,
          batchId,
          fitnessFileIds: uploadedFileIds,
          visibility: visibilityParsed.data,
          // Only sent when set, so a plain import's job is the same as before.
          ...(matchExistingPosts ? { matchExistingPosts } : {})
        }
      })
      batchQueued = true

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: {
          batchId,
          fileCount: uploadedFileIds.length
        }
      })
    } catch (error) {
      if (!batchQueued && uploadedFileIds.length > 0) {
        await Promise.all(
          uploadedFileIds.map(async (fileId) => {
            const deleted = await deleteFitnessFile(database, fileId).catch(
              () => false
            )
            if (!deleted) {
              logger.error({
                message: 'Failed to rollback imported fitness file',
                actorId: currentActor.id,
                batchId,
                fileId
              })
            }
          })
        )
      }

      const nodeError = error as Error
      logger.error({
        message: 'Error importing fitness files',
        actorId: currentActor.id,
        batchId,
        error: nodeError.message
      })

      // Only with an inline queue: "Add to a matching post" runs the import
      // here, under the actor's import lock, and another import held it for
      // the whole wait. The upload is rolled back above, so it can be resent.
      if (nodeError instanceof ImportLockTimeoutError) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: { error: ACTOR_IMPORT_BUSY_MESSAGE },
          responseStatusCode: 409
        })
      }

      if (nodeError instanceof QuotaExceededError) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: { error: await describeStorageFull(database, currentActor) },
          responseStatusCode: 413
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
