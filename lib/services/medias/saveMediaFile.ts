import { Database } from '@/lib/database/types'
import { checkUploads } from '@/lib/services/contentChecks/checkUploads'
import { buildUploadMediaDetails } from '@/lib/services/gallery/uploadMediaDetails'
import {
  MediaValidationError,
  StorageFullError
} from '@/lib/services/medias/errors'
import { sanitizeStoredFileName } from '@/lib/services/medias/fileName'
import type { JpegChromaSubsampling } from '@/lib/services/medias/imageOutputFormat'
import { getOwnerMediaAttachment } from '@/lib/services/medias/mediaDetails'
import {
  checkQuotaAvailable,
  describeStorageFull,
  getUploadQuotaReservation,
  requireQuota
} from '@/lib/services/medias/quota'
import { readValidThumbnail } from '@/lib/services/medias/thumbnailInput'
import {
  MediaSchema,
  MediaStorageSaveFileOutput
} from '@/lib/services/medias/types'
import { getMaxMediaUploadSize } from '@/lib/services/medias/uploadSizeLimit'
import { Actor } from '@/lib/types/domain/actor'

export interface SavedOriginalMedia {
  path: string
  /** The size of the bytes actually stored, not of the upload. */
  bytes: number
  /** The MIME type of the bytes actually stored. */
  contentType?: string
  metaData: {
    width?: number
    height?: number
    autoOrient?: {
      width: number
      height: number
    }
    pages?: number
  }
  previewImage?: Buffer | null
  blurhash?: string | null
  focus?: { x: number; y: number } | null
}

export interface SavedThumbnail {
  path: string
  outputInfo: {
    size: number
    width?: number
    height?: number
  }
  contentType: string
}

export interface MediaSaveDriver {
  saveVideoFile(
    file: File,
    options: { manualFocus?: { x: number; y: number } | null }
  ): Promise<SavedOriginalMedia>
  saveImageFile(
    file: File,
    options: {
      manualFocus?: { x: number; y: number } | null
      jpegChromaSubsampling?: JpegChromaSubsampling
    }
  ): Promise<SavedOriginalMedia>
  saveThumbnailBuffer(buffer: Buffer): Promise<SavedThumbnail>
  deleteFile(path: string): Promise<boolean>
  reclaimStored?(originalPath: string, thumbnailPath?: string): Promise<void>
}

export interface SaveMediaFileParams {
  database: Database
  host: string
  actor: Actor
  media: MediaSchema
  driver: MediaSaveDriver
  // Gallery details (EXIF date, gear, place, `inGallery`) are only built for
  // a user's own media upload. Avatars, headers, emoji and fitness maps skip
  // them, so they never join the gallery or create gear.
  withGalleryDetails?: boolean
  skipUploadCheck?: boolean
  jpegChromaSubsampling?: JpegChromaSubsampling
}

export const reclaimStoredMedia = async (
  deleteFile: (filePath: string) => Promise<boolean>,
  originalPath: string,
  thumbnailPath?: string
): Promise<void> => {
  await Promise.all(
    [originalPath, thumbnailPath]
      .filter((stored): stored is string => stored !== undefined)
      .map((stored) => deleteFile(stored).catch(() => false))
  )
}

export const saveMediaFile = async ({
  database,
  host,
  actor,
  media,
  driver,
  withGalleryDetails = false,
  skipUploadCheck = false,
  jpegChromaSubsampling
}: SaveMediaFileParams): Promise<MediaStorageSaveFileOutput | null> => {
  const { file } = media
  if (!file.type.startsWith('image') && !file.type.startsWith('video')) {
    return null
  }

  // Read and validate the thumbnail before anything is written, so unusable
  // bytes cannot leave a stored original behind.
  const thumbnailBuffer = media.thumbnail
    ? await readValidThumbnail(media.thumbnail)
    : null

  // Check quota before saving; see `getUploadQuotaReservation` for why the
  // thumbnail's share of it is an estimate.
  await requireQuota(database, actor, getUploadQuotaReservation(media))

  if (!skipUploadCheck) {
    await checkUploads(database, actor, [file, media.thumbnail])
  }

  const {
    path,
    bytes: storedBytes,
    contentType: storedContentType,
    metaData,
    previewImage,
    blurhash,
    focus
  } = file.type.startsWith('video')
    ? await driver.saveVideoFile(file, { manualFocus: media.focus })
    : await driver.saveImageFile(file, {
        manualFocus: media.focus,
        jpegChromaSubsampling
      })

  const reclaim = (originalPath: string, thumbnailPath?: string) =>
    driver.reclaimStored
      ? driver.reclaimStored(originalPath, thumbnailPath)
      : reclaimStoredMedia(
          driver.deleteFile.bind(driver),
          originalPath,
          thumbnailPath
        )

  // A caller-supplied thumbnail wins; a video otherwise falls back to the
  // frame extracted from it. Animated images also get a first-frame preview.
  const thumbnailSource = thumbnailBuffer ?? previewImage
  let thumbnail: SavedThumbnail | null
  try {
    thumbnail = thumbnailSource
      ? await driver.saveThumbnailBuffer(thumbnailSource)
      : null
  } catch (error) {
    // The thumbnail's bytes were validated above, so this is a storage fault
    // of ours: keep the error — it has to stay a logged 500, not a 422 the
    // client will not retry — but put the original back first.
    await reclaim(path)
    throw error
  }

  // The stored copy is what the account is metered for, and a re-encode can
  // come out larger than the upload (a transparent image re-encoded as PNG, or
  // a heavily compressed JPEG re-encoded at quality 90). Refuse it the way the
  // presigned path does, before the row is written, and reclaim what this
  // attempt stored. The early `file.size` check
  // above stays as the first gate; this one sees the encoded bytes.
  const maxFileSize = await getMaxMediaUploadSize(
    database,
    actor.account?.id,
    file.type
  )
  if (storedBytes > maxFileSize) {
    await reclaim(path, thumbnail?.path)
    throw new MediaValidationError(
      'Uploaded image is too large once its metadata is removed'
    )
  }
  // `checkQuotaAvailable` is a read-only check, so this second, accurate pass
  // neither double-counts the reservation above nor leaves one behind.
  const storedQuota = await checkQuotaAvailable(
    database,
    actor,
    storedBytes + (thumbnail?.outputInfo.size ?? 0)
  )
  if (!storedQuota.available) {
    await reclaim(path, thumbnail?.path)
    throw new StorageFullError(await describeStorageFull(database, actor))
  }

  // Read from the ORIGINAL bytes: the stored image is re-encoded without EXIF.
  // Videos carry no readable EXIF here, but still get `inGallery` from the
  // owner's gallery default.
  const details = withGalleryDetails
    ? await buildUploadMediaDetails({
        database,
        actorId: actor.id,
        original: file.type.startsWith('image')
          ? Buffer.from(await file.arrayBuffer())
          : null
      })
    : undefined

  let storedMedia
  try {
    storedMedia = await database.createMedia({
      actorId: actor.id,
      original: {
        path,
        bytes: storedBytes,
        mimeType: storedContentType ?? file.type,
        metaData: {
          width: metaData.autoOrient?.width ?? metaData.width ?? 0,
          height: metaData.autoOrient?.height ?? metaData.height ?? 0,
          ...(metaData.pages && metaData.pages > 1
            ? { pages: metaData.pages }
            : {})
        },
        fileName: sanitizeStoredFileName(file.name)
      },
      ...(thumbnail
        ? {
            // Use the resized image's actual size/dimensions (outputInfo), not
            // the input image's metadata.
            thumbnail: {
              path: thumbnail.path,
              bytes: thumbnail.outputInfo.size,
              mimeType: thumbnail.contentType,
              metaData: {
                width: thumbnail.outputInfo.width ?? 0,
                height: thumbnail.outputInfo.height ?? 0
              }
            }
          }
        : null),
      ...(media.description ? { description: media.description } : null),
      ...(focus ? { focus } : null),
      ...(blurhash ? { blurhash } : null),
      ...(details ? { details } : null)
    })
  } catch (error) {
    await reclaim(path, thumbnail?.path)
    throw error
  }

  if (!storedMedia) {
    await reclaim(path, thumbnail?.path)
    throw new Error('Fail to store media')
  }

  return getOwnerMediaAttachment(database, storedMedia, host)
}
