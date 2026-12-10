'use client'

import { useRefreshedStatus } from '@/lib/client/refreshedStatuses'
import type { Status } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

import { withRefreshedStatusBody } from './statusArray'

/**
 * The status with a finished background job's body (a fitness route map and
 * caption) merged in place, keeping the feed copy's interaction state. Reads
 * the refreshed copy published for the original status id; a boost keeps its
 * wrapper and takes the body on the wrapped status. Idempotent, so a card that
 * renders `PostBody` under `Post` can apply it at both levels.
 */
export const useStatusWithRefreshedBody = (status: Status): Status => {
  const refreshedStatus = useRefreshedStatus(getActualStatus(status).id)
  if (!refreshedStatus) return status
  if (status.type === StatusType.enum.Announce) {
    return {
      ...status,
      originalStatus: withRefreshedStatusBody(
        status.originalStatus,
        refreshedStatus
      )
    }
  }
  return withRefreshedStatusBody(status, refreshedStatus)
}
