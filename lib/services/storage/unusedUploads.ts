import { z } from 'zod'

import { DELETE_UNUSED_UPLOAD_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

export const UnusedUploadJobData = z.object({
  storage: z.enum(['media', 'fitness']),
  // The media or fitness file the URL was made for.
  id: z.string(),
  path: z.string(),
  // Nothing looks again after this one.
  isLast: z.boolean().default(false)
})
type UnusedUpload = Omit<z.infer<typeof UnusedUploadJobData>, 'isLast'>

// An upload that began just before its URL expired may still be running then.
const UPLOAD_GRACE_SECONDS = 60 * 60
// A very slow one is found by a second look.
const LAST_LOOK_SECONDS = 24 * 60 * 60

const queueLook = (
  { storage, id, path }: UnusedUpload,
  delaySeconds: number,
  isLast: boolean
) =>
  getQueue().publish({
    id: getHashFromString(
      `${storage}:${path}#unused-upload${isLast ? '/last' : ''}`
    ),
    name: DELETE_UNUSED_UPLOAD_JOB_NAME,
    data: { storage, id, path, isLast },
    delaySeconds
  })

/** Has the object of an upload that is gone looked at a day later once more. */
export const queueLastLook = (upload: UnusedUpload) =>
  queueLook(upload, LAST_LOOK_SECONDS, true)

/**
 * Has the object behind an upload URL looked at once more when the URL no
 * longer works. The URL outlives what it was made for: an upload that is
 * deleted, refused or replaced meanwhile can be sent again, and would stay in
 * the storage with no row that counts it. An upload still there at that look is
 * not looked at again. The in-process queue has no delayed
 * jobs, so nothing looks again there.
 */
export const watchPresignedUpload = async (
  data: UnusedUpload,
  expiresInSeconds: number
): Promise<void> => {
  try {
    if (getQueue().dropsDelayedJobs) return
    await queueLook(data, expiresInSeconds + UPLOAD_GRACE_SECONDS, false)
  } catch (error) {
    // The upload itself is fine.
    logger.error({
      message: 'Failed to queue the last look at a presigned upload',
      ...data,
      err: toLoggableError(error)
    })
  }
}
