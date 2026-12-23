import type { MediaCheck } from '@/lib/database/domains/contentCheck/types'
import type { Media } from '@/lib/database/domains/media/types'
import type { Database } from '@/lib/database/types'
import { PLAN_LIMITS } from '@/lib/services/billing/plans'
import { getStoredMediaExtension } from '@/lib/services/medias/fileName'
import {
  type StoredImage,
  readStoredImage
} from '@/lib/services/medias/readStoredMedia'
import { extractVideoPreviewFrame } from '@/lib/services/medias/videoPreview'

import { classifyImage } from './classifyImage'
import {
  type ContentCheckResult,
  ContentCheckUnavailableError,
  combineResults
} from './verdict'

// The largest video any plan takes.
const MAX_VIDEO_BYTES = PLAN_LIMITS.domain.maxVideoBytes

const readStored = async (
  database: Database,
  path: string,
  maxBytes?: number
): Promise<StoredImage> => {
  const stored = await readStoredImage(database, path, maxBytes).catch(
    (error: unknown) => {
      throw new ContentCheckUnavailableError(
        `The stored file could not be read: ${error instanceof Error ? error.message : 'unknown error'}`
      )
    }
  )
  if (!stored) {
    throw new ContentCheckUnavailableError('The stored file is missing')
  }
  return stored
}

// What a viewer sees: the image, or a frame of the video, and the thumbnail,
// which can be a picture of the uploader's own choice. Null when there is
// nothing to look at.
const readPictures = async (
  database: Database,
  { original, thumbnail }: Media
): Promise<StoredImage[] | null> => {
  const pictures = thumbnail ? [await readStored(database, thumbnail.path)] : []
  if (original.mimeType.startsWith('image')) {
    pictures.push(await readStored(database, original.path))
  } else if (original.mimeType.startsWith('video')) {
    const { buffer } = await readStored(
      database,
      original.path,
      MAX_VIDEO_BYTES
    )
    const frame = await extractVideoPreviewFrame(
      buffer,
      getStoredMediaExtension(original.mimeType, original.fileName ?? 'video')
    ).catch(() => null)
    if (!frame) return null
    pictures.push({ buffer: frame, mimeType: 'image/jpeg' })
  }
  return pictures.length > 0 ? pictures : null
}

const checkOne = async (
  database: Database,
  media: Media
): Promise<ContentCheckResult> => {
  const pictures = await readPictures(database, media)
  if (!pictures) {
    return { verdict: 'hold', reasons: ['the file could not be assessed'] }
  }
  return combineResults(
    await Promise.all(
      pictures.map(({ buffer, mimeType }) => classifyImage(buffer, mimeType))
    )
  )
}

/**
 * What the pictures of these uploads show. A finding is stored, so a file is
 * looked at once however often it is posted.
 *
 * @throws ContentCheckUnavailableError
 */
export const checkMedia = async (
  database: Database,
  { accountId, mediaIds }: { accountId: string; mediaIds: string[] }
): Promise<ContentCheckResult> => {
  if (mediaIds.length === 0) return combineResults([])
  const [checks, medias] = await Promise.all([
    database.getMediaChecks({ mediaIds }),
    database.getMediaByIdsForAccount({ mediaIds, accountId })
  ])
  const checkedIds = new Set(checks.map(({ mediaId }) => mediaId))
  // Settled one by one, so that a file that could be checked is not checked
  // again because another one could not.
  const results = await Promise.allSettled(
    medias
      .filter(({ id }) => !checkedIds.has(String(id)))
      .map(async (media): Promise<MediaCheck> =>
        database.saveMediaCheck({
          mediaId: String(media.id),
          ...(await checkOne(database, media))
        })
      )
  )
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason
    checks.push(result.value)
  }
  return combineResults(checks)
}
