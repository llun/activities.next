import type { Database } from '@/lib/database/types'
import { CHECK_MEDIA_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Has an upload checked while its post is still being written. Never fails the
 * upload: a file without a finding is checked when it is posted.
 */
export const queueMediaCheck = async (
  database: Database,
  { accountId, mediaId }: { accountId: string | undefined; mediaId: string }
): Promise<void> => {
  if (!accountId) return
  try {
    const subscription = await database.getBillingSubscription({ accountId })
    if (subscription?.plan !== 'shared') return
    await getQueue().publish({
      id: getHashFromString(`${mediaId}#check`),
      name: CHECK_MEDIA_JOB_NAME,
      data: { accountId, mediaId }
    })
  } catch (error) {
    logger.warn({
      message: 'Failed to queue the check of an upload',
      mediaId,
      err: toLoggableError(error)
    })
  }
}
