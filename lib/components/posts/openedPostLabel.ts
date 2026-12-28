import { formatDistance } from 'date-fns/formatDistance'

import type { Status } from '@/lib/types/domain/status'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

/**
 * What the opened post is announced as when `j` or `k` moves to it
 * (`data-post-label`): it has no link to itself to take a name from.
 */
export const getOpenedPostLabel = (status: Status, currentTime: number) => {
  const { actor, createdAt } = getActualStatus(status)
  const name = actor?.name || actor?.username
  return `Post${name ? ` by ${name}` : ''}, ${formatDistance(createdAt, currentTime)} ago`
}
