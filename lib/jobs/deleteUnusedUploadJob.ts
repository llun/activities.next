import { deleteStoredFitnessFile } from '@/lib/services/fitness-files'
import { deleteMediaFile } from '@/lib/services/medias'
import {
  UnusedUploadJobData,
  queueLastLook
} from '@/lib/services/storage/unusedUploads'
import { logger } from '@/lib/utils/logger'

import { createJobHandle } from './createJobHandle'
import { DELETE_UNUSED_UPLOAD_JOB_NAME } from './names'

/**
 * Deletes the object of an upload URL that has expired, unless the upload it
 * was made for still uses it (`watchPresignedUpload`). Paths are random and
 * never used twice, so a second delete harms nothing.
 */
export const deleteUnusedUploadJob = createJobHandle(
  DELETE_UNUSED_UPLOAD_JOB_NAME,
  async (database, message) => {
    const { storage, id, path, isLast } = UnusedUploadJobData.parse(
      message.data
    )
    const isUsed =
      storage === 'media'
        ? await database.isMediaFileInUse({ mediaId: id, path })
        : (await database.getFitnessFile({ id }))?.path === path
    if (isUsed) return
    const deleted =
      storage === 'media'
        ? await deleteMediaFile(database, path)
        : await deleteStoredFitnessFile(database, path)
    // The queue tries again.
    if (!deleted) throw new Error('Failed to delete an unused upload')
    logger.info({ message: 'Deleted an unused upload', storage, id, path })
    if (!isLast) await queueLastLook({ storage, id, path })
  }
)
