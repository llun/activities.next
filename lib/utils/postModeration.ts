import type { Actor } from '@/lib/types/domain/actor'
import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'
import {
  type BlueskyLabelPrefs,
  decideBlueskyLabels
} from '@/lib/utils/blueskyLabels'

/** Settings › Preferences › Media display. */
export type MediaDisplay = NonNullable<Actor['readingExpandMedia']>

export type PostModeration = {
  // Left out of timelines and notifications; one muted row in a thread.
  hidden: boolean
  // The whole post waits behind the content-warning card.
  warning: { label: string; labeledBy: string } | null
  // The post's media waits behind a blurred cover.
  mediaCover: { label: string; detail: string } | null
}

const NO_MODERATION: PostModeration = {
  hidden: false,
  warning: null,
  mediaCover: null
}

export type PostModerationViewer = {
  // The post is the viewer's own (their actor or their linked Bluesky account).
  isOwn: boolean
  signedIn: boolean
  labelPrefs: BlueskyLabelPrefs
  mediaDisplay: MediaDisplay
  now?: number
}

/**
 * What this viewer sees of a post: decided per viewer at render time, never
 * stored, since a shared status is the same row for every local viewer. A
 * Bluesky post's stored labels decide for it (its `sensitive` flag only for a
 * post stored before labels were kept); other posts' `sensitive` flag covers
 * their media unless Media display is "show all". "Hide all" covers all media
 * nothing else covers. The viewer's own posts are never covered.
 */
export const getPostModeration = (
  status: Pick<StatusNote | StatusPoll, 'sensitive' | 'blueskyLabels'>,
  { isOwn, signedIn, labelPrefs, mediaDisplay, now }: PostModerationViewer
): PostModeration => {
  if (isOwn) return NO_MODERATION
  const labeled = status.blueskyLabels !== undefined
  const decision = labeled
    ? decideBlueskyLabels(status.blueskyLabels, labelPrefs, { signedIn, now })
    : null
  if (decision?.action === 'hide') {
    return { hidden: true, warning: null, mediaCover: null }
  }
  const warning =
    decision?.action === 'warn'
      ? { label: decision.label, labeledBy: decision.labeledBy }
      : null
  const mediaLabel =
    decision?.action === 'media'
      ? decision
      : decision?.action === 'warn'
        ? decision.media
        : undefined
  const mediaCover = mediaLabel
    ? { label: mediaLabel.label, detail: `Labeled by ${mediaLabel.labeledBy}` }
    : !labeled && status.sensitive && mediaDisplay === 'default'
      ? { label: 'Sensitive media', detail: 'Marked sensitive by the author' }
      : mediaDisplay === 'hide_all'
        ? {
            label: 'Media hidden',
            detail: 'Hidden by your media display setting'
          }
        : null
  return { hidden: false, warning, mediaCover }
}
