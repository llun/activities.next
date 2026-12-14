'use client'

import { FC, useEffect, useRef, useState } from 'react'

import { useReportNotificationFailure } from '@/app/(timeline)/notifications/NotificationFailures'
import type { FollowBackStatus } from '@/app/(timeline)/notifications/types'
import { follow, getFollowStatus } from '@/lib/client'
import { AccountHandle } from '@/lib/components/actors/AccountHandle'
import {
  OFFLINE_MESSAGE,
  OfflineTooltip,
  useIsOffline
} from '@/lib/components/posts/actions/actionButtonShared'
import { Button } from '@/lib/components/ui/button'
import type { Mastodon } from '@/lib/types/activitypub'

interface Props {
  account: Mastodon.Account
  /** Whether the viewer already follows them, read when the page loaded. */
  initialStatus?: FollowBackStatus
}

// The body of a follow (new follower) notification: the actor handle plus a
// "Follow back" action, offered only to someone the viewer does not already
// follow (or has not already asked to); otherwise a quiet Following or
// Requested. The "<name> followed you" headline lives in NotificationItem.
export const FollowNotification: FC<Props> = ({ account, initialStatus }) => {
  const [state, setState] = useState<
    'idle' | 'loading' | 'done' | 'requested' | 'error' | 'offline'
  >(
    initialStatus === 'following'
      ? 'done'
      : initialStatus === 'requested'
        ? 'requested'
        : 'idle'
  )

  const offline = useIsOffline()
  // After a press, focus moves to the Following / Requested text that takes
  // the button's place, never to the page.
  const statusRef = useRef<HTMLSpanElement>(null)
  // A failure is said in the page's one Alert, above the list.
  const report = useReportNotificationFailure()
  const failureKey = `follow-back:${account.id}`
  const reportFollowBackFailure = () =>
    report(failureKey, {
      message: `Couldn't follow back @${account.acct}.`,
      onRetry: () => void handleFollowBack()
    })
  const followedHereRef = useRef(false)
  useEffect(() => {
    if (!followedHereRef.current) return
    if (state !== 'done' && state !== 'requested') return
    followedHereRef.current = false
    statusRef.current?.focus()
  }, [state])

  const handleFollowBack = async () => {
    if (state === 'loading') return
    if (offline) {
      setState('offline')
      return
    }
    setState('loading')
    report(failureKey, null)
    try {
      const ok = await follow({ targetActorId: account.id })
      if (!ok) {
        setState('error')
        reportFollowBackFailure()
        return
      }
      // A locked account answers with a request, not a follow.
      // The follow went through, so only a read that says "following" is
      // taken as that; anything else (a request, or a failed read) shows as
      // Requested until the next load.
      const status = await getFollowStatus({ targetActorId: account.id }).catch(
        () => 'requested' as const
      )
      followedHereRef.current = true
      setState(status === 'following' ? 'done' : 'requested')
    } catch {
      setState('error')
      reportFollowBackFailure()
    }
  }

  return (
    <div className="mt-1.5">
      <div className="flex items-center justify-between gap-3">
        <AccountHandle handle={account.acct} className="text-sm" />
        {state === 'done' || state === 'requested' ? (
          <span
            ref={statusRef}
            tabIndex={-1}
            className="shrink-0 text-sm font-medium text-muted-foreground"
          >
            {state === 'done' ? 'Following' : 'Requested'}
          </span>
        ) : (
          <OfflineTooltip offline={offline}>
            <Button
              size="sm"
              variant="outline"
              className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={handleFollowBack}
              // Busy is never `disabled`: that would drop keyboard focus.
              aria-disabled={offline || state === 'loading' || undefined}
              aria-busy={state === 'loading' || undefined}
            >
              Follow back
            </Button>
          </OfflineTooltip>
        )}
      </div>
      {offline && state === 'offline' && (
        <p className="mt-1 text-xs text-destructive-text" role="status">
          {OFFLINE_MESSAGE}
        </p>
      )}
    </div>
  )
}
