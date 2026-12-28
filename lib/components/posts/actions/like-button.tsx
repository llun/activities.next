import { Heart } from 'lucide-react'
import { FC, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { likeStatus, undoLikeStatus } from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import { announceLikeChanged } from '@/lib/client/likeEvents'
import { updateListPlaces } from '@/lib/client/listPlaceChanges'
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

/** Sends one like or unlike; answers what to tell the member if it fails. */
const requestLike = async (
  statusId: string,
  isLiked: boolean
): Promise<string | null> => {
  const failureMessage = isLiked
    ? 'Failed to like post. Please try again.'
    : 'Failed to unlike post. Please try again.'
  try {
    const success = isLiked
      ? await likeStatus({ statusId })
      : await undoLikeStatus({ statusId })
    return success === false ? failureMessage : null
  } catch (caught) {
    return caught instanceof ApiRequestError && caught.message
      ? caught.message
      : failureMessage
  }
}

interface LikeState {
  isActorLiked: boolean
  totalLikes: number
}

/** The same post liked or not by the member, its count following. */
const withLike = (state: LikeState, isActorLiked: boolean): LikeState => ({
  isActorLiked,
  totalLikes: Math.max(
    0,
    state.totalLikes + Number(isActorLiked) - Number(state.isActorLiked)
  )
})

export const LikeButton: FC<LikeButtonProps> = ({
  currentActor,
  status,
  targetLabel,
  onLikeChanged,
  errorAlign = 'start',
  size = 'default'
}) => {
  // What the server last said, in the props or in answer to a press.
  const [confirmed, setConfirmed] = useState<LikeState>({
    isActorLiked: status.isActorLiked,
    totalLikes: status.totalLikes
  })
  // What the member's last press asked for, shown while a request runs, over
  // whatever new props say meanwhile.
  const [wanted, setWanted] = useState<boolean | null>(null)
  const [isSwelling, setIsSwelling] = useState(false)
  const [error, setError] = useDismissingError()
  const offline = useIsOffline()
  // The running request, which later presses steer instead of starting another.
  // `known` is what the page last knew: a like that was already in place
  // (another button for the same post got there first) is not reported again
  // and counted twice.
  const requestRef = useRef<{
    statusId: string
    wanted: boolean
    known: boolean
  } | null>(null)

  useEffect(() => {
    setConfirmed({
      isActorLiked: status.isActorLiked,
      totalLikes: status.totalLikes
    })
    setError(null)
    const request = requestRef.current
    if (request?.statusId === status.id) {
      request.known = status.isActorLiked
    } else if (request) {
      requestRef.current = null
      setWanted(null)
      setIsSwelling(false)
    }
  }, [status.id, status.isActorLiked, status.totalLikes, setError])

  const { isActorLiked, totalLikes } = withLike(
    confirmed,
    wanted ?? confirmed.isActorLiked
  )

  const press = async () => {
    const running = requestRef.current
    const nextWanted = !(running?.wanted ?? isActorLiked)
    setWanted(nextWanted)
    setIsSwelling(nextWanted)
    setError(null)
    if (running) {
      running.wanted = nextWanted
      return
    }

    const request = {
      statusId: status.id,
      wanted: nextWanted,
      known: confirmed.isActorLiked
    }
    requestRef.current = request
    let answer: boolean | null = null
    let failure: string | null = null
    for (;;) {
      const isLiked = request.wanted
      failure = await requestLike(status.id, isLiked)
      if (failure !== null) break

      answer = isLiked
      if (request.wanted === isLiked) break
    }

    // The page hears where the presses ended, not each step: Liked posts swaps
    // the post for an Undo row on an unlike, even one already taken back.
    if (answer !== null && answer !== request.known) {
      const isLiked = answer
      updateListPlaces(status.id, (target) => ({
        ...target,
        ...withLike(target, isLiked)
      }))
      // Rendered before the error below, which new props would clear.
      flushSync(() => {
        onLikeChanged?.(status, isLiked)
        announceLikeChanged({ statusId: status.id, isLiked })
      })
    }
    // This button shows another post by now.
    if (requestRef.current !== request) return
    requestRef.current = null
    // Rendered at once: a press right after this starts from what it reads.
    flushSync(() => {
      setConfirmed((previous) =>
        withLike(previous, answer ?? previous.isActorLiked)
      )
      setWanted(null)
      setError(failure)
    })
  }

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

  return (
    <span className="relative inline-flex items-center justify-center">
      <OfflineTooltip offline={offline}>
        <button
          data-post-action="like"
          title={offline ? undefined : likeLabel}
          aria-label={likeLabel}
          aria-disabled={offline || isOwnPost || undefined}
          className={cn(
            ACTION_BUTTON_CLASS,
            size === 'compact' && COMPACT_ACTION_BUTTON_CLASS,
            isOwnPost &&
              'aria-disabled:cursor-default aria-disabled:opacity-100 hover:bg-transparent',
            isActorLiked ? 'text-like-text' : 'hover:text-like-icon'
          )}
          onClick={(e) => {
            e.stopPropagation()
            if (isOwnPost) return
            if (offline) {
              setError(OFFLINE_MESSAGE)
              return
            }
            void press()
          }}
        >
          <Heart
            className={cn('h-4 w-4', {
              'fill-current text-like-icon': isActorLiked,
              'like-swell': isSwelling
            })}
            onAnimationEnd={() => setIsSwelling(false)}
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
