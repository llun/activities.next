import { MessageCircle } from 'lucide-react'
import { FC } from 'react'

import {
  ACTION_BUTTON_CLASS,
  ActionButtonError,
  useDismissingError
} from '@/lib/components/posts/actions/actionButtonShared'
import { usePlaybackPreferences } from '@/lib/components/preferences/PlaybackPreferencesContext'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import { BLUESKY_REPLY_DISABLED_MESSAGE } from '@/lib/utils/blueskyText'

import { getReplyCount } from './replyCount'

interface Props {
  className?: string
  status: StatusNote | StatusPoll
  /**
   * Names the post when the row's buttons do not all act on one ("the latest
   * post" on a combined post), so the label says which one it replies to.
   */
  targetLabel?: string
  onReply?: (status: Status) => void
}

export const ReplyButton: FC<Props> = ({ status, targetLabel, onReply }) => {
  const [error, setError] = useDismissingError()
  const { showCounts } = usePlaybackPreferences()
  // The Reading switch hides the number, never the button.
  const replyCount = showCounts ? getReplyCount(status) : 0
  const target = targetLabel ?? 'post'
  const replyDisabled = status.blueskyReplyDisabled === true
  const replyLabel = replyDisabled
    ? 'Replies are limited on Bluesky'
    : replyCount > 0
      ? `Reply to ${target}, ${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}`
      : `Reply to ${target}`

  return (
    <span className="relative inline-flex items-center justify-center">
      <button
        className={cn(
          ACTION_BUTTON_CLASS,
          // Unavailable from the start, not a failure on press: dimmed, and
          // its reason is a neutral note rather than a red error.
          replyDisabled
            ? 'cursor-not-allowed opacity-50'
            : 'hover:text-reply-icon'
        )}
        title={replyLabel}
        aria-label={replyLabel}
        aria-disabled={replyDisabled || undefined}
        onClick={() => {
          if (replyDisabled) {
            setError(BLUESKY_REPLY_DISABLED_MESSAGE)
            return
          }
          onReply?.(status)
        }}
      >
        <MessageCircle className="h-4 w-4" />
        {replyCount > 0 && <span>{replyCount}</span>}
      </button>
      {error ? (
        <ActionButtonError
          message={error}
          testId="reply-error"
          tone={replyDisabled ? 'note' : 'error'}
        />
      ) : null}
    </span>
  )
}
