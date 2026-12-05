'use client'

import { useCallback } from 'react'

// Apart from `./usePostModeration`, whose list hook pulls the status text
// helpers: gallery cards on light public pages only need this.
import {
  type PostModerationContextValue,
  usePostModerationContext
} from '@/lib/components/preferences/PostModerationContext'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'
import {
  type PostModeration,
  getPostModeration
} from '@/lib/utils/postModeration'

export const moderationFor = (
  status: Pick<
    StatusNote | StatusPoll,
    'actorId' | 'sensitive' | 'blueskyLabels'
  >,
  {
    signedIn,
    ownActorIds,
    labelPrefs,
    mediaDisplay
  }: PostModerationContextValue
) =>
  getPostModeration(status, {
    isOwn: ownActorIds.includes(status.actorId),
    signedIn,
    labelPrefs,
    mediaDisplay
  })

type ModeratedAttachment = Pick<
  Attachment,
  'actorId' | 'statusSensitive' | 'statusBlueskyLabels'
>

/** The moderation input of the post a standalone attachment belongs to. */
export const attachmentModerationInput = (attachment: ModeratedAttachment) => ({
  actorId: attachment.actorId,
  sensitive: attachment.statusSensitive ?? false,
  blueskyLabels: attachment.statusBlueskyLabels
})

/** Per-viewer moderation for a standalone attachment (media tab, gallery). */
export const useAttachmentModeration = () => {
  const context = usePostModerationContext()
  return useCallback(
    (attachment: ModeratedAttachment): PostModeration =>
      moderationFor(attachmentModerationInput(attachment), context),
    [context]
  )
}
