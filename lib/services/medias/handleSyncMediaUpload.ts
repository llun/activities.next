import { NextRequest } from 'next/server'

import { getConfig } from '@/lib/config'
import { Database } from '@/lib/database/types'
import { generateAltText } from '@/lib/services/altText/openai'
import {
  actionLimitResponse,
  checkMediaUploadLimit
} from '@/lib/services/billing/checkActionLimits'
import { ContentCheckUnavailableError } from '@/lib/services/contentChecks/verdict'
import { getServedHostConfig } from '@/lib/services/domains/servedDomainSnapshot'
import { publishPlaceLookup } from '@/lib/services/gallery/lookups/publishLookups'
import { getGallerySettingsOrDefaults } from '@/lib/services/gallery/uploadMediaDetails'
import { saveMedia } from '@/lib/services/medias'
import {
  MediaValidationError,
  StorageFullError
} from '@/lib/services/medias/errors'
import { getStoredMediaExtension } from '@/lib/services/medias/fileName'
import { buildOwnerMediaDetails } from '@/lib/services/medias/mediaDetails'
import { getMediaPathFromFileUrl } from '@/lib/services/medias/mediaFileUrl'
import { readStoredImage } from '@/lib/services/medias/readStoredMedia'
import {
  MediaSchema,
  MediaStorageSaveFileOutput
} from '@/lib/services/medias/types'
import { exceedsMaxMediaUploadSize } from '@/lib/services/medias/uploadSizeLimit'
import { extractVideoPreviewFrame } from '@/lib/services/medias/videoPreview'
import { expectedActorMismatchResponse } from '@/lib/services/statuses/expectedActorMismatch'
import { Actor } from '@/lib/types/domain/actor'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_422,
  ERROR_500,
  ERROR_503,
  apiResponse
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'

// Re-reads the upload's owner details into `response`, best effort: a failed
// read keeps the details the upload already returned.
const refreshDetails = async (
  database: Database,
  response: Pick<MediaStorageSaveFileOutput, 'id' | 'details'>,
  accountId: string
) => {
  try {
    const media = await database.getMediaByIdForAccount({
      mediaId: response.id,
      accountId
    })
    if (media) response.details = await buildOwnerMediaDetails(database, media)
  } catch (error) {
    logger.warn({
      message: 'Failed to re-read the details of an uploaded media',
      mediaId: response.id,
      err: toLoggableError(error)
    })
  }
}

// Shared handler for the two synchronous upload endpoints (POST /api/v1/media
// and POST /api/v2/media). Both accept the same params (file, thumbnail,
// description, focus) and, because `saveMedia` is synchronous in every storage
// driver here, both return 200 with a fully-populated MediaAttachment (there is
// no async/202 path — that only exists in the separate presigned flow). The
// only per-route difference is the trace name and CORS allow-list, which stay
// at the route level.
export const handleSyncMediaUpload = async (
  req: NextRequest,
  context: { database: Database; currentActor: Actor },
  corsHeaders: HttpMethod[]
) => {
  const { database, currentActor } = context

  // A queued upload from the web client names its profile: refuse another
  // one before the body is read or anything is stored.
  const actorMismatch = expectedActorMismatchResponse(
    req,
    currentActor.id,
    corsHeaders
  )
  if (actorMismatch) return actorMismatch

  // A malformed multipart body is a client error (422), so parse it separately
  // from the upload work below — only genuine processing failures map to 500.
  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return apiResponse({
      req,
      allowedMethods: corsHeaders,
      data: ERROR_422,
      responseStatusCode: 422
    })
  }

  const media = MediaSchema.safeParse(Object.fromEntries(form.entries()))
  if (!media.success) {
    return apiResponse({
      req,
      allowedMethods: corsHeaders,
      data: ERROR_422,
      responseStatusCode: 422
    })
  }

  // The upload cap is the resolved `media.maxFileSize` server setting, which
  // needs a database read, so it is checked here rather than in MediaSchema.
  // Same 422 the schema failure above returns — Mastodon's "Validation failed".
  const isOversize = await exceedsMaxMediaUploadSize(
    [media.data.file, media.data.thumbnail],
    database,
    currentActor.account?.id
  )
  if (isOversize) {
    return apiResponse({
      req,
      allowedMethods: corsHeaders,
      data: ERROR_422,
      responseStatusCode: 422
    })
  }

  const planLimit = await checkMediaUploadLimit(database, currentActor)
  if (planLimit) return actionLimitResponse(req, corsHeaders, planLimit)

  try {
    const response = await saveMedia(database, currentActor, media.data, {
      withGalleryDetails: true
    })
    if (!response) {
      return apiResponse({
        req,
        allowedMethods: corsHeaders,
        data: ERROR_422,
        responseStatusCode: 422
      })
    }

    if (
      response.description === null &&
      (response.type === 'image' || response.type === 'video') &&
      currentActor.account?.id
    ) {
      const { altText } = getConfig()
      // The owner can turn auto-describe off in their gallery settings; the
      // instance having an alt text service configured is not enough.
      const { autoDescribe } = await getGallerySettingsOrDefaults(
        database,
        currentActor.id
      )
      if (altText && autoDescribe) {
        // generateAltText itself never throws, but this try/catch also
        // guards the buffer read, the frame extraction and the
        // database.updateMedia() write below, all of which can — so it
        // stays, unlike the equivalent dead catch removed from
        // S3StorageFile.ts's presigned path.
        try {
          const isVideo = response.type === 'video'
          // An image is described from the STORED copy, which is already inside
          // the 4000x4000 box: decoding the raw upload again would cost the
          // full input resolution (an AVIF cannot shrink-on-load). A video has
          // no stored frame to read, so its preview is still extracted from the
          // upload.
          let previewBuffer: Buffer | null
          let previewMimeType = isVideo ? 'image/jpeg' : response.mime_type
          if (isVideo) {
            previewBuffer = await extractVideoPreviewFrame(
              Buffer.from(await media.data.file.arrayBuffer()),
              getStoredMediaExtension(
                media.data.file.type,
                media.data.file.name
              )
            )
          } else {
            const path = getMediaPathFromFileUrl(
              response.url,
              getServedHostConfig()
            )
            const stored = path ? await readStoredImage(database, path) : null
            previewBuffer = stored?.buffer ?? null
            if (stored?.mimeType) previewMimeType = stored.mimeType
          }
          if (!previewBuffer) {
            throw new Error('The stored media could not be read for alt text')
          }
          const generatedDescription = await generateAltText(
            altText,
            previewBuffer,
            previewMimeType
          )
          if (generatedDescription) {
            await database.updateMedia({
              mediaId: response.id,
              accountId: currentActor.account.id,
              description: generatedDescription
            })
            response.description = generatedDescription
          }
        } catch (error) {
          logger.warn({
            message: 'Failed to populate generated alt text on media row',
            err: toLoggableError(error)
          })
        }
      }
    }

    // Name the place from the coordinates. After the alt text so the first
    // lookup never delays it, and never failing the upload: publishing swallows
    // its own errors (under NoQueue the job runs here, bounded by its timeouts).
    const { latitude, longitude } = response.details?.place ?? {}
    if (
      typeof latitude === 'number' &&
      typeof longitude === 'number' &&
      currentActor.account?.id
    ) {
      const published = await publishPlaceLookup({
        mediaId: response.id,
        latitude,
        longitude
      })
      // The details above were built before the lookup was queued. Under
      // NoQueue it has already run, so answer with what it wrote; on a real
      // queue this reads the `pending` the upload recorded.
      if (published) {
        await refreshDetails(database, response, currentActor.account.id)
      }
    }

    return apiResponse({
      req,
      allowedMethods: corsHeaders,
      data: response
    })
  } catch (e) {
    // Client-actionable failures (quota exceeded, unsupported/invalid media)
    // are 422 (Mastodon's "Validation failed"); only genuine internal/processing
    // faults are 500.
    if (e instanceof MediaValidationError) {
      return apiResponse({
        req,
        allowedMethods: corsHeaders,
        data: e instanceof StorageFullError ? { error: e.message } : ERROR_422,
        responseStatusCode: 422
      })
    }
    // Not stored: the file could not be looked up. Trying again can work.
    if (e instanceof ContentCheckUnavailableError) {
      logger.error({
        message: 'An upload could not be checked and was refused',
        actorId: currentActor.id,
        err: e
      })
      return apiResponse({
        req,
        allowedMethods: corsHeaders,
        data: ERROR_503,
        responseStatusCode: 503
      })
    }
    const nodeErr = e as NodeJS.ErrnoException
    logger.error(nodeErr)
    return apiResponse({
      req,
      allowedMethods: corsHeaders,
      data: ERROR_500,
      responseStatusCode: 500
    })
  }
}
