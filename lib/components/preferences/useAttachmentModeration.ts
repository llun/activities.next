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

/**
 * Moderation of a post's media shown on its own (media tab, gallery), where
 * no post card carries the content warning: the warning covers the media.
 */
export const mediaModerationFor = (
  status: Parameters<typeof moderationFor>[0],
  context: PostModerationContextValue
): PostModeration => {
  const moderation = moderationFor(status, context)
  if (moderation.mediaCover || !moderation.warning) return moderation
  return {
    ...moderation,
    mediaCover: {
      label: moderation.warning.label,
      detail: `Labeled by ${moderation.warning.labeledBy}`
    }
  }
}

/** Per-viewer moderation for a standalone attachment (media tab, gallery). */
export const useAttachmentModeration = () => {
  const context = usePostModerationContext()
  return useCallback(
    (attachment: ModeratedAttachment): PostModeration =>
      mediaModerationFor(attachmentModerationInput(attachment), context),
    [context]
  )
}
