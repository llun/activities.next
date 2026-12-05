'use client'

import { useCallback } from 'react'

import { usePostModerationContext } from '@/lib/components/preferences/PostModerationContext'
import { moderationFor } from '@/lib/components/preferences/useAttachmentModeration'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import type { PostModeration } from '@/lib/utils/postModeration'
import { getActualStatus } from '@/lib/utils/text/processStatusText'

/** What the current viewer sees of a post (its covers, or that it is hidden). */
export const usePostModeration = (
  status: Pick<
    StatusNote | StatusPoll,
    'actorId' | 'sensitive' | 'blueskyLabels'
  >
): PostModeration => moderationFor(status, usePostModerationContext())

/**
 * Whether a row is hidden from the current viewer (a boost by what it boosts),
 * for lists that leave hidden posts out.
 */
export const useIsPostHidden = () => {
  const context = usePostModerationContext()
  return useCallback(
    (status: Status) => moderationFor(getActualStatus(status), context).hidden,
    [context]
  )
}
