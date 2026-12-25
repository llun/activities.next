import { NextRequest } from 'next/server'
import sharp from 'sharp'

import { getDatabase } from '@/lib/database'
import {
  MAX_AVIF_INPUT_PIXELS,
  MAX_IMAGE_INPUT_PIXELS
} from '@/lib/services/medias/constants'
import {
  STORED_MEDIA_READ_MAX_BYTES,
  readStoredImage
} from '@/lib/services/medias/readStoredMedia'
import { getServedMediaHeaders } from '@/lib/services/medias/servedMediaHeaders'
import {
  PREVIEW_IMAGE_JPEG_QUALITY,
  PREVIEW_IMAGE_MAX_EDGE,
  getAttachmentPreviewSourceUrl,
  getLocalAttachmentMediaPath,
  getPublicLocalStatusPreviewContext
} from '@/lib/services/statuses/statusPreview'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import { isPublicId } from '@/lib/utils/publicId'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiRateLimitedResponse
} from '@/lib/utils/response'
import { StreamByteLimitError } from '@/lib/utils/streamLimit'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

import { checkPreviewImageRateLimit } from './rateLimit'

export const dynamic = 'force-dynamic'

// 5 minutes public cache: absorbs unfurl bursts from chat apps while ensuring a
// post made private, sensitive, CW'd or deleted stops being served promptly.
export const PREVIEW_IMAGE_CACHE_CONTROL = 'public, max-age=300, s-maxage=300'

const ALLOWED_METHODS = [HttpMethod.enum.GET]
const URL_HASH_PATTERN = /^[a-f0-9]{64}$/i
const ATTACHMENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/
const ACCEPTED_SHARP_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'heif'])

interface PreviewImageLimits {
  maxInputBytes: number
  maxInputPixels: number
}

const DEFAULT_LIMITS: PreviewImageLimits = {
  maxInputBytes: STORED_MEDIA_READ_MAX_BYTES,
  maxInputPixels: MAX_IMAGE_INPUT_PIXELS
}

let activeLimits: PreviewImageLimits = DEFAULT_LIMITS

export const setPreviewImageLimitsForTests = (
  overrides: Partial<PreviewImageLimits> | null
) => {
  activeLimits = overrides
    ? { ...DEFAULT_LIMITS, ...overrides }
    : DEFAULT_LIMITS
}

interface Params {
  id: string
  attachmentId: string
}

const isOversizedPixelError = (error: unknown): boolean =>
  error instanceof Error && /pixel limit/i.test(error.message)

export const GET = traceApiRoute(
  'getStatusPreviewImage',
  async (req: NextRequest, context: { params: Promise<Params> }) => {
    const rateLimit = checkPreviewImageRateLimit(req)
    if (!rateLimit.allowed) {
      const response = apiRateLimitedResponse(
        req,
        rateLimit.retryAfterSeconds,
        ALLOWED_METHODS
      )
      response.headers.set('Cache-Control', 'no-store')
      return response
    }

    const { id, attachmentId } = await context.params
    const isStatusPublicId = isPublicId(id)
    const isStatusUrlHash = !isStatusPublicId && URL_HASH_PATTERN.test(id)
    if (
      (!isStatusPublicId && !isStatusUrlHash) ||
      !ATTACHMENT_ID_PATTERN.test(attachmentId)
    ) {
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }

    const database = getDatabase()
    if (!database) {
      return apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }

    const status = isStatusPublicId
      ? await database.getStatusFromPublicId({ publicId: id })
      : await database.getStatusFromUrlHash({ urlHash: id.toLowerCase() })
    if (!status) {
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }

    // Re-check signed-out visibility, author state, server filters, CW and
    // sensitivity on every uncached request.
    const preview = await getPublicLocalStatusPreviewContext(database, status)
    if (!preview || preview.hasContentWarning || preview.isSensitive) {
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }

    const attachment = (preview.actualStatus.attachments ?? []).find(
      (item) => item.id === attachmentId
    )
    if (!attachment) {
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }

    const mediaPath = getLocalAttachmentMediaPath(
      getAttachmentPreviewSourceUrl(attachment)
    )
    if (!mediaPath) {
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }

    const { maxInputBytes, maxInputPixels } = activeLimits
    let stored
    try {
      stored = await readStoredImage(database, mediaPath, maxInputBytes)
    } catch (error) {
      if (error instanceof StreamByteLimitError) {
        return apiErrorResponse(HTTP_STATUS.PAYLOAD_TOO_LARGE)
      }
      logger.error({
        message: 'Failed to read stored image for status link preview',
        statusId: preview.actualStatus.id,
        attachmentId,
        err: toLoggableError(error)
      })
      return apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }
    if (!stored) {
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }

    let metadata
    try {
      metadata = await sharp(stored.buffer, {
        limitInputPixels: maxInputPixels
      }).metadata()
    } catch (error) {
      if (isOversizedPixelError(error)) {
        return apiErrorResponse(HTTP_STATUS.PAYLOAD_TOO_LARGE)
      }
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }

    const format = metadata.format ?? ''
    if (
      !ACCEPTED_SHARP_FORMATS.has(format) ||
      (format === 'heif' && metadata.compression !== 'av1')
    ) {
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }

    const width = metadata.width ?? 0
    const height = metadata.pageHeight ?? metadata.height ?? 0
    const pixelLimit =
      format === 'heif'
        ? Math.min(maxInputPixels, MAX_AVIF_INPUT_PIXELS)
        : maxInputPixels
    if (width <= 0 || height <= 0) {
      return apiErrorResponse(HTTP_STATUS.NOT_FOUND)
    }
    if (width * height > pixelLimit) {
      return apiErrorResponse(HTTP_STATUS.PAYLOAD_TOO_LARGE)
    }

    let outputBuffer: Buffer
    try {
      outputBuffer = await sharp(stored.buffer, {
        limitInputPixels: pixelLimit
      })
        .rotate()
        .resize(PREVIEW_IMAGE_MAX_EDGE, PREVIEW_IMAGE_MAX_EDGE, {
          fit: 'inside',
          withoutEnlargement: true
        })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: PREVIEW_IMAGE_JPEG_QUALITY, progressive: false })
        .toBuffer()
    } catch (error) {
      if (isOversizedPixelError(error)) {
        return apiErrorResponse(HTTP_STATUS.PAYLOAD_TOO_LARGE)
      }
      logger.error({
        message: 'Failed to encode JPEG preview image',
        statusId: preview.actualStatus.id,
        attachmentId,
        err: toLoggableError(error)
      })
      return apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }

    const headers = getServedMediaHeaders('image/jpeg')
    headers.set('Cache-Control', PREVIEW_IMAGE_CACHE_CONTROL)
    headers.set('Content-Length', String(outputBuffer.byteLength))

    if (req.method === 'HEAD') {
      return new Response(null, { status: HTTP_STATUS.OK, headers })
    }
    return new Response(new Uint8Array(outputBuffer), {
      status: HTTP_STATUS.OK,
      headers
    })
  },
  {
    addAttributes: async (_req, context) => {
      const { id, attachmentId } = await context.params
      return {
        hasStatusId: Boolean(id),
        hasAttachmentId: Boolean(attachmentId)
      }
    }
  }
)
