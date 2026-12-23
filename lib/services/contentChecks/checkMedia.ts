import type { MediaCheck } from '@/lib/database/domains/contentCheck/types'
import type { Media } from '@/lib/database/domains/media/types'
import type { Database } from '@/lib/database/types'
import { PLAN_LIMITS } from '@/lib/services/billing/plans'
import { getServedHostConfig } from '@/lib/services/domains/servedDomainSnapshot'
import { getStoredMediaExtension } from '@/lib/services/medias/fileName'
import { getMediaPathFromFileUrl } from '@/lib/services/medias/mediaFileUrl'
import {
  type StoredImage,
  readStoredImage
} from '@/lib/services/medias/readStoredMedia'
import { extractVideoPreviewFrame } from '@/lib/services/medias/videoPreview'
import type { Attachment } from '@/lib/types/domain/attachment'

import { classifyImage } from './classifyImage'
import {
  type ContentCheckResult,
  ContentCheckUnavailableError,
  combineResults
} from './verdict'

// The largest video any plan takes.
const MAX_VIDEO_BYTES = PLAN_LIMITS.domain.maxVideoBytes

/** One stored file. An edited photo has several, each with its own path. */
export type StoredFile = {
  path: string
  mimeType: string
  // The upload it belongs to, when that is known.
  mediaId: string | null
}

/** The files a new post of this upload shows: it and its thumbnail. */
export const getMediaFiles = ({
  id,
  original,
  thumbnail
}: Pick<Media, 'id' | 'original' | 'thumbnail'>): StoredFile[] =>
  [original, ...(thumbnail ? [thumbnail] : [])].map(({ path, mimeType }) => ({
    path,
    mimeType,
    mediaId: String(id)
  }))

/**
 * The files a stored post shows. They can be other ones than those its uploads
 * have now: a photo can be edited for the gallery only.
 */
export const getAttachmentFiles = (attachments: Attachment[]): StoredFile[] =>
  attachments.flatMap(
    ({ url, thumbnailUrl, mediaType, mediaId, isRouteMap }) => {
      // The server drew the route map itself.
      if (isRouteMap) return []
      return [
        { url, mimeType: mediaType },
        { url: thumbnailUrl, mimeType: 'image/*' }
      ].flatMap((file) => {
        const path =
          file.url && getMediaPathFromFileUrl(file.url, getServedHostConfig())
        return path
          ? [
              {
                path,
                mimeType: file.mimeType,
                mediaId: mediaId == null ? null : String(mediaId)
              }
            ]
          : []
      })
    }
  )

class MissingFileError extends ContentCheckUnavailableError {}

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
  if (!stored) throw new MissingFileError('The stored file is missing')
  return stored
}

// What a viewer sees: the image, or a frame of the video. Null when there is
// nothing to look at.
const readPicture = async (
  database: Database,
  { path, mimeType }: StoredFile
): Promise<StoredImage | null> => {
  if (mimeType.startsWith('image')) return readStored(database, path)
  if (!mimeType.startsWith('video')) return null
  const { buffer } = await readStored(database, path, MAX_VIDEO_BYTES)
  const frame = await extractVideoPreviewFrame(
    buffer,
    getStoredMediaExtension(mimeType, path)
  ).catch(() => null)
  return frame && { buffer: frame, mimeType: 'image/jpeg' }
}

const checkFile = async (
  database: Database,
  file: StoredFile
): Promise<ContentCheckResult> => {
  const picture = await readPicture(database, file)
  return picture
    ? classifyImage(picture.buffer, picture.mimeType)
    : { verdict: 'hold', reasons: ['the file could not be assessed'] }
}

const isDeleted = async (database: Database, { mediaId }: StoredFile) =>
  mediaId !== null &&
  !(await database.getMediaWithAttachedStatusIds({ mediaId }))

/**
 * What these files show. A finding is stored by path, and a path never gets
 * another file, so each is looked at once however often it is posted.
 *
 * @throws ContentCheckUnavailableError
 */
export const checkFiles = async (
  database: Database,
  files: StoredFile[]
): Promise<ContentCheckResult> => {
  const byPath = new Map(files.map((file) => [file.path, file]))
  const checks = await database.getMediaChecks({ paths: [...byPath.keys()] })
  for (const { path } of checks) byPath.delete(path)
  // Settled one by one, so that a file that could be checked is not checked
  // again because another one could not.
  const results = await Promise.allSettled(
    [...byPath.values()].map(async (file): Promise<MediaCheck> => {
      let result: ContentCheckResult
      try {
        result = await checkFile(database, file)
      } catch (error) {
        // An upload its owner deleted leaves nothing to look at. Not saved:
        // it is no finding about a file.
        if (
          error instanceof MissingFileError &&
          (await isDeleted(database, file))
        )
          return { path: file.path, verdict: 'ok', reasons: [] }
        throw error
      }
      return database.saveMediaCheck({
        path: file.path,
        mediaId: file.mediaId,
        ...result
      })
    })
  )
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason
    checks.push(result.value)
  }
  return combineResults(checks)
}

/**
 * Whether a stored post shows a file that nothing has looked at. An upload its
 * owner deleted does not count: `checkFiles` stores nothing about it.
 */
export const hasUncheckedFile = async (
  database: Database,
  attachments: Attachment[]
): Promise<boolean> => {
  const byPath = new Map(
    getAttachmentFiles(attachments).map((file) => [file.path, file])
  )
  const checks = await database.getMediaChecks({ paths: [...byPath.keys()] })
  for (const { path } of checks) byPath.delete(path)
  for (const file of byPath.values()) {
    if (!(await isDeleted(database, file))) return true
  }
  return false
}
