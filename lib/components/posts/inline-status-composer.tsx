'use client'

import { FC } from 'react'

import { PostBox } from '@/lib/components/post-box/post-box'
import { Alert } from '@/lib/components/surface/Alert'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { BLUESKY_REPLY_DISABLED_MESSAGE } from '@/lib/utils/blueskyText'

import { StatusReplyBox } from './status-reply-box'
import { StatusComposerMode } from './useInlineComposer'

interface Props {
  host: string
  profile: ActorProfile
  mode: StatusComposerMode
  // Always the resolved note/poll for the target post.
  status: StatusNote | StatusPoll
  isMediaUploadEnabled?: boolean
  onCancel: () => void
  /** A reply specifically was created (distinct from quote/root create). */
  onReplyCreated?: (status: Status) => void
  /** A reply or quote produced a new status. */
  onCreated?: (status: Status) => void
  /** An edit updated the target status in place. */
  onUpdated?: (status: Status) => void
  /** The composer sits right under its target: no "Replying to" card. */
  hideReplyTarget?: boolean
}

/**
 * The single inline composer shared by every post surface (timeline, profile,
 * lists, favourites, bookmarks, hashtags, search, status detail).
 * It renders beneath the target post so reply, quote, and edit behave
 * identically everywhere. Reply uses the compact `StatusReplyBox`; quote and
 * edit use the full `PostBox` in the matching mode. On success it bubbles the
 * created/updated status to the caller and then closes.
 *
 * Keep this the only place that maps a composer "mode" to a composer component
 * so a page can never diverge in which authoring actions a post offers.
 */
export const InlineStatusComposer: FC<Props> = ({
  host,
  profile,
  mode,
  status,
  isMediaUploadEnabled,
  onCancel,
  onCreated,
  onReplyCreated,
  onUpdated,
  hideReplyTarget
}) => {
  if (mode === 'reply') {
    if (status.blueskyReplyDisabled)
      return <Alert tone="info" title={BLUESKY_REPLY_DISABLED_MESSAGE} />

    // `contents` keeps the wrapper out of layout; it only carries the marker.
    return (
      <div className="contents" data-row-overlay>
        <StatusReplyBox
          profile={profile}
          replyStatus={status}
          isMediaUploadEnabled={isMediaUploadEnabled}
          hideTarget={hideReplyTarget}
          onCancel={onCancel}
          onPostCreated={(created) => {
            if (onReplyCreated) {
              onReplyCreated(created)
            } else {
              onCreated?.(created)
            }
            onCancel()
          }}
        />
      </div>
    )
  }

  return (
    <div className="mt-4 border-t border-border/40 pt-4" data-row-overlay>
      <PostBox
        host={host}
        profile={profile}
        isMediaUploadEnabled={isMediaUploadEnabled}
        quotedStatus={mode === 'quote' ? status : undefined}
        editStatus={mode === 'edit' ? status : undefined}
        onPostCreated={(created) => {
          onCreated?.(created)
          onCancel()
        }}
        onPostUpdated={(updated) => {
          onUpdated?.(updated)
          onCancel()
        }}
        onDiscardReply={onCancel}
        onDiscardQuote={onCancel}
        onDiscardEdit={onCancel}
        onHandedOff={onCancel}
      />
    </div>
  )
}
