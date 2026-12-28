'use client'

import { Loader2 } from 'lucide-react'
import { FC, PointerEvent, useEffect, useRef, useState } from 'react'

import {
  FollowStatusType,
  follow,
  getFollowStatus,
  unfollow
} from '@/lib/client'
import {
  OFFLINE_MESSAGE,
  OfflineTooltip,
  useIsOffline
} from '@/lib/components/posts/actions/actionButtonShared'
import { Button } from '@/lib/components/ui/button'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'
import { cn } from '@/lib/utils'

export interface FollowActionProps {
  targetActorId: string
  isLoggedIn: boolean
  initialRelationship?: MastodonRelationship | null
  /** `sm` in a search row; the default on a profile and in follow lists. */
  size?: 'default' | 'sm'
  /**
   * Where a refusal goes. Without it the reason is a small line under the
   * button (a list row); a profile passes it to show one Alert under its
   * whole action row, so the row itself never breaks.
   */
  onError?: (message: string | null) => void
  /**
   * Back online after the offline message went to `onError`. A row whose
   * Alert other actions share passes it to clear only that message, since a
   * later refusal may have replaced it; without it `onError(null)` is sent.
   */
  onOfflineCleared?: () => void
  /**
   * The new state after a follow or unfollow, so a list that keeps
   * relationships (search) shows it again when the row remounts.
   */
  onChange?: (status: FollowStatusType) => void
}

const getStatusFromRelationship = (
  relationship?: MastodonRelationship | null
): FollowStatusType | undefined => {
  if (relationship === undefined) return undefined
  if (!relationship) return 'not_following'
  if (relationship.following) return 'following'
  if (relationship.requested) return 'requested'
  return 'not_following'
}

const FALLBACK_ERROR = 'Something went wrong. Please try again.'

// Follow, and the followed state. Following (or a pending request) is a quiet
// outline button that names the state; pointing at it or focusing it shows
// what pressing it does, in red: Unfollow (or Cancel request). There is no
// hover on touch, so there the first tap shows that and a second tap does it.
// Red stays for that moment only: Block is the only red at rest.
export const FollowAction: FC<FollowActionProps> = ({
  targetActorId,
  isLoggedIn,
  initialRelationship,
  size = 'default',
  onError,
  onOfflineCleared,
  onChange
}) => {
  const [followingStatus, setFollowingStatus] = useState<
    FollowStatusType | undefined
  >(() => getStatusFromRelationship(initialRelationship))

  const offline = useIsOffline()
  const [offlineError, setOfflineError] = useState(false)
  // Why the server refused the last change (a Bluesky follow without a
  // linked account, say).
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  // Showing what a press on Following / Requested does (Unfollow / Cancel
  // request): while pointed at or focused, or after a first tap on touch.
  const [revealed, setRevealed] = useState(false)
  const armedRef = useRef(false)
  const pressRef = useRef<{ touch: boolean; armed: boolean }>({
    touch: false,
    armed: false
  })

  // Back online: drop the message so it can't reappear on the next outage.
  // A row that takes refusals (onError) shows it in its own Alert too, so it
  // never breaks the row.
  const offlineReportedRef = useRef(false)
  useEffect(() => {
    if (offline) return
    setOfflineError(false)
    if (offlineReportedRef.current) {
      offlineReportedRef.current = false
      if (onOfflineCleared) onOfflineCleared()
      else onError?.(null)
    }
  }, [offline, onError, onOfflineCleared])

  useEffect(() => {
    // Signed out there is no relationship to ask for.
    if (isLoggedIn && initialRelationship === undefined) {
      getFollowStatus({ targetActorId }).then(setFollowingStatus)
    }
  }, [isLoggedIn, targetActorId, initialRelationship])

  const showError = (message: string | null) => {
    if (onError) onError(message)
    else setError(message)
  }

  const disarm = () => {
    armedRef.current = false
    setRevealed(false)
  }

  // Offline: no request, just say why.
  const guard = (run: () => Promise<void>) => () => {
    if (offline) {
      if (onError) {
        offlineReportedRef.current = true
        onError(OFFLINE_MESSAGE)
      } else setOfflineError(true)
      return
    }
    if (pending) return
    setOfflineError(false)
    showError(null)
    setPending(true)
    run()
      .catch((failure: unknown) =>
        showError(
          failure instanceof Error && failure.message
            ? failure.message
            : FALLBACK_ERROR
        )
      )
      .finally(() => {
        setPending(false)
        disarm()
      })
  }

  const onFollow = async () => {
    await follow({ targetActorId })
    // After following, check actual status from API since it might be 'requested'
    // The follow went through, so a read that fails or says "not following"
    // is wrong: a request is the safe reading (it settles on the next load).
    const read = await getFollowStatus({ targetActorId }).catch(
      () => 'not_following' as const
    )
    const newStatus = read === 'not_following' ? 'requested' : read
    setFollowingStatus(newStatus)
    onChange?.(newStatus)
  }

  // Unfollowing or cancelling a pending request uses the same unfollow API.
  const onUnfollow = async () => {
    await unfollow({ targetActorId })
    setFollowingStatus('not_following')
    onChange?.('not_following')
  }

  if (!isLoggedIn) return null
  if (followingStatus === undefined) return null

  const followed = followingStatus !== 'not_following'
  const label = !followed
    ? 'Follow'
    : followingStatus === 'requested'
      ? revealed
        ? 'Cancel request'
        : 'Requested'
      : revealed
        ? 'Unfollow'
        : 'Following'
  const run = guard(followed ? onUnfollow : onFollow)

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    pressRef.current = {
      touch: event.pointerType === 'touch',
      armed: armedRef.current
    }
  }

  const onClick = () => {
    const press = pressRef.current
    pressRef.current = { touch: false, armed: false }
    // A first tap on touch only shows what a second tap does.
    if (followed && press.touch && !press.armed && !offline) {
      armedRef.current = true
      setRevealed(true)
      return
    }
    run()
  }

  const errorText = onError ? null : error

  return (
    <div className="flex-shrink-0">
      <OfflineTooltip offline={offline}>
        <Button
          variant={followed ? 'outline' : 'default'}
          size={size}
          type="button"
          // Never `disabled` while busy: that drops keyboard focus to the
          // page. `guard` ignores a press while one is in flight.
          aria-disabled={offline || pending || undefined}
          aria-busy={pending || undefined}
          data-revealed={(followed && revealed) || undefined}
          className={cn(
            'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
            'data-[revealed]:border-destructive-text data-[revealed]:text-destructive-text'
          )}
          onPointerDown={onPointerDown}
          onMouseEnter={() => followed && setRevealed(true)}
          onMouseLeave={() => !armedRef.current && setRevealed(false)}
          onFocus={() => followed && setRevealed(true)}
          onPointerCancel={() => {
            pressRef.current = { touch: false, armed: false }
          }}
          onBlur={() => {
            pressRef.current = { touch: false, armed: false }
            disarm()
          }}
          onClick={onClick}
        >
          {pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {label}
        </Button>
      </OfflineTooltip>
      {offline && offlineError && (
        <p className="mt-1 text-xs text-destructive-text" role="status">
          {OFFLINE_MESSAGE}
        </p>
      )}
      {errorText && (
        // Wraps under the button rather than widening it in a list row.
        <p
          className="mt-1 max-w-48 text-xs text-pretty text-destructive-text"
          role="alert"
        >
          {errorText}
        </p>
      )}
    </div>
  )
}
