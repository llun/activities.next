import { z } from 'zod'

import { checkMedia } from '@/lib/services/contentChecks/checkMedia'
import { ContentCheckUnavailableError } from '@/lib/services/contentChecks/verdict'
import { logger } from '@/lib/utils/logger'

import { createJobHandle } from './createJobHandle'
import { CHECK_MEDIA_JOB_NAME } from './names'

const JobData = z.object({ accountId: z.string(), mediaId: z.string() })

/**
 * Checks an upload while its post is still being written, so that posting does
 * not have to wait for it. Only a head start: a file without a finding is
 * checked when it is posted.
 */
export const checkMediaJob = createJobHandle(
  CHECK_MEDIA_JOB_NAME,
  async (database, message) => {
    const { accountId, mediaId } = JobData.parse(message.data)
    try {
      await checkMedia(database, { accountId, mediaIds: [mediaId] })
    } catch (error) {
      if (!(error instanceof ContentCheckUnavailableError)) throw error
      logger.warn({
        message: 'An upload could not be checked ahead of its post',
        mediaId,
        err: error
      })
    }
  }
)
