import { z } from 'zod'

import {
  actionLimitResponse,
  checkMediaUploadLimit
} from '@/lib/services/billing/checkActionLimits'
import { ContentCheckUnavailableError } from '@/lib/services/contentChecks/verdict'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import {
  PresignedUploadValidationError,
  completePresignedMediaUpload,
  getPresignedUrl,
  supportsPresignedUploads
} from '@/lib/services/medias'
import { StorageFullError } from '@/lib/services/medias/errors'
import { isStorageFullMessage } from '@/lib/services/medias/storageFull'
import { PresigedMediaInput } from '@/lib/services/medias/types'
import { exceedsMaxMediaUploadSize } from '@/lib/services/medias/uploadSizeLimit'
import { expectedActorMismatchResponse } from '@/lib/services/statuses/expectedActorMismatch'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_404,
  ERROR_422,
  ERROR_500,
  ERROR_503,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.POST,
  HttpMethod.enum.PATCH
]

const CompletePresignedUploadInput = z.object({
  mediaId: z.string().min(1)
})

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const POST = traceApiRoute(
  'getPresignedUrl',
  AuthenticatedGuard(async (req, context) => {
    const { database, currentActor } = context
    // Before the pending media row and the presigned URL are created.
    const actorMismatch = expectedActorMismatchResponse(
      req,
      currentActor.id,
      CORS_HEADERS
    )
    if (actorMismatch) return actorMismatch
    try {
      const content = await req.json()
      const parsed = PresigedMediaInput.safeParse(content)
      // The size cap is the resolved `media.maxFileSize` server setting (a
      // database read), so it is checked here rather than in PresigedMediaInput.
      if (
        !parsed.success ||
        (await exceedsMaxMediaUploadSize(
          [{ size: parsed.data.size, type: parsed.data.contentType }],
          database,
          currentActor.account?.id
        ))
      ) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_422,
          responseStatusCode: 422
        })
      }

      // Without presigned uploads the client sends the file to the media
      // endpoint next, which counts it.
      const planLimit = supportsPresignedUploads()
        ? await checkMediaUploadLimit(database, currentActor)
        : null
      if (planLimit) return actionLimitResponse(req, CORS_HEADERS, planLimit)

      const presigned = await getPresignedUrl(
        database,
        currentActor,
        parsed.data
      )

      if (!presigned) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { presigned }
      })
    } catch (error) {
      if (error instanceof ContentCheckUnavailableError) {
        logger.error({
          message: 'An upload could not be checked and was not signed',
          actorId: currentActor.id,
          err: error
        })
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_503,
          responseStatusCode: 503
        })
      }
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data:
          error instanceof StorageFullError
            ? { error: error.message }
            : ERROR_422,
        responseStatusCode: 422
      })
    }
  })
)

export const PATCH = traceApiRoute(
  'completePresignedMediaUpload',
  AuthenticatedGuard(async (req, context) => {
    const { database, currentActor } = context
    const actorMismatch = expectedActorMismatchResponse(
      req,
      currentActor.id,
      CORS_HEADERS
    )
    if (actorMismatch) return actorMismatch
    try {
      const parsed = CompletePresignedUploadInput.safeParse(
        await req.json().catch(() => null)
      )
      if (!parsed.success) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_422,
          responseStatusCode: 422
        })
      }

      const media = await completePresignedMediaUpload(
        database,
        currentActor,
        parsed.data.mediaId
      )
      if (!media) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { media }
      })
    } catch (error) {
      if (error instanceof PresignedUploadValidationError) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: isStorageFullMessage(error.message)
            ? { error: error.message }
            : ERROR_422,
          responseStatusCode: 422
        })
      }
      // The upload stays pending: completing it again can work.
      if (error instanceof ContentCheckUnavailableError) {
        logger.error({
          message: 'An upload could not be checked and stays pending',
          actorId: currentActor.id,
          err: error
        })
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_503,
          responseStatusCode: 503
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
