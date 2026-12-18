import { Heart } from 'lucide-react'
import { FC, useEffect, useRef, useState } from 'react'

import { likeStatus, undoLikeStatus } from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import { announceLikeChanged } from '@/lib/client/likeEvents'
import {
  ACTION_BUTTON_CLASS,
  ActionButtonError,
  COMPACT_ACTION_BUTTON_CLASS,
  OFFLINE_MESSAGE,
  OfflineTooltip,
  useDismissingError,
  useIsOffline
} from '@/lib/components/posts/actions/actionButtonShared'
import { usePlaybackPreferences } from '@/lib/components/preferences/PlaybackPreferencesContext'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'

interface LikeButtonProps {
  currentActor?: ActorProfile
  status: StatusNote | StatusPoll
  /** Names the post when the row's buttons act on different ones. */
  targetLabel?: string
  onLikeChanged?: (status: StatusNote | StatusPoll, isLiked: boolean) => void
  /** Which edge the failure message hangs from; `end` for a button at the right edge of its row. */
  errorAlign?: 'start' | 'end'
  /** `compact` keeps the button 24px tall with or without a count, for rows built around 24px (its touch target still reaches 44px; see `COMPACT_ACTION_BUTTON_CLASS`). */
  size?: 'default' | 'compact'
}

export const LikeButton: FC<LikeButtonProps> = ({
  currentActor,
  status,
  targetLabel,
  onLikeChanged,
  errorAlign = 'start',
  size = 'default'
}) => {
  const [{ isActorLiked, totalLikes }, setLikeState] = useState({
    isActorLiked: status.isActorLiked,
    totalLikes: status.totalLikes
  })
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [error, setError] = useDismissingError()
  const offline = useIsOffline()
  // The liked state as last known, read after a request so a like that was
  // already in place (another button for the same post got there first) is not
  // announced again and counted twice.
  const likedRef = useRef(status.isActorLiked)

  useEffect(() => {
    likedRef.current = status.isActorLiked
    setLikeState({
      isActorLiked: status.isActorLiked,
      totalLikes: status.totalLikes
    })
    setError(null)
  }, [status.id, status.isActorLiked, status.totalLikes, setError])

  const { showCounts } = usePlaybackPreferences()
  const isOwnPost = status.actorId === currentActor?.id
  // The Reading switch hides the number, never the button.
  const shownLikes = showCounts ? totalLikes : 0
  const likeVerb = `${isActorLiked ? 'Unlike' : 'Like'}${
    targetLabel ? ` ${targetLabel}` : ''
  }`
  const countText = `${shownLikes} ${shownLikes === 1 ? 'like' : 'likes'}`
  // You cannot like your own post: say so and show the count at full
  // strength, rather than a greyed-out button that looks broken.
  const ownLabel = !showCounts
    ? `Likes on ${targetLabel ?? 'your post'}`
    : targetLabel
      ? `${shownLikes > 0 ? countText : 'No likes yet'} on ${targetLabel}`
      : shownLikes > 0
        ? `${countText} on your post`
        : 'No likes on your post yet'
  const likeLabel = isOwnPost
    ? ownLabel
    : shownLikes > 0
      ? `${likeVerb}, ${countText}`
      : likeVerb
  const failureMessage = isActorLiked
    ? 'Failed to unlike post. Please try again.'
    : 'Failed to like post. Please try again.'

  return (
    <span className="relative inline-flex items-center justify-center">
      <OfflineTooltip offline={offline}>
        <button
          data-post-action="like"
          title={offline ? undefined : likeLabel}
          aria-label={likeLabel}
          disabled={isLoading}
          aria-disabled={offline || isOwnPost || undefined}
          className={cn(
            ACTION_BUTTON_CLASS,
            size === 'compact' && COMPACT_ACTION_BUTTON_CLASS,
            isOwnPost &&
              'aria-disabled:cursor-default aria-disabled:opacity-100 hover:bg-transparent',
            isActorLiked ? 'text-like-text' : 'hover:text-like-icon'
          )}
          onClick={async (e) => {
            e.stopPropagation()
            if (isOwnPost || isLoading) return
            if (offline) {
              setError(OFFLINE_MESSAGE)
              return
            }

            setIsLoading(true)
            setError(null)
            try {
              const nextIsActorLiked = !isActorLiked
              const success = isActorLiked
                ? await undoLikeStatus({ statusId: status.id })
                : await likeStatus({ statusId: status.id })

              if (success === false) {
                setError(failureMessage)
                return
              }

              const changed = likedRef.current !== nextIsActorLiked
              likedRef.current = nextIsActorLiked
              setLikeState((prev) => {
                if (prev.isActorLiked === nextIsActorLiked) return prev

                return {
                  isActorLiked: nextIsActorLiked,
                  totalLikes: nextIsActorLiked
                    ? prev.totalLikes + 1
                    : Math.max(0, prev.totalLikes - 1)
                }
              })
              onLikeChanged?.(status, nextIsActorLiked)
              if (changed) {
                announceLikeChanged({
                  statusId: status.id,
                  isLiked: nextIsActorLiked
                })
              }
            } catch (caught) {
              setError(
                caught instanceof ApiRequestError && caught.message
                  ? caught.message
                  : failureMessage
              )
            } finally {
              setIsLoading(false)
            }
          }}
        >
          <Heart
            className={cn('h-4 w-4', {
              'fill-current text-like-icon': isActorLiked
            })}
          />
          {shownLikes > 0 && <span>{shownLikes}</span>}
        </button>
      </OfflineTooltip>
      {error ? (
        <ActionButtonError
          message={error}
          testId="like-error"
          align={errorAlign}
        />
      ) : null}
    </span>
  )
}
