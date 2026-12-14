'use client'

import { useRouter } from 'next/navigation'
import { FC, useRef, useState } from 'react'

import { useReportNotificationFailure } from '@/app/(timeline)/notifications/NotificationFailures'
import type { FollowRequestInitialStatus } from '@/app/(timeline)/notifications/types'
import { acceptFollowRequest, rejectFollowRequest } from '@/lib/client'
import { Button } from '@/lib/components/ui/button'
import type { Mastodon } from '@/lib/types/activitypub'
import { cn } from '@/lib/utils'

interface Props {
  account: Mastodon.Account
  // The server-resolved state of the request. Defaults to 'pending' so a row
  // with no resolved status still offers the actions.
  initialStatus?: FollowRequestInitialStatus
}

// Labels for the non-pending states (pending renders the action buttons).
const STATUS_LABEL: Record<
  Exclude<FollowRequestInitialStatus, 'pending'>,
  string
> = {
  accepted: 'Approved',
  rejected: 'Rejected',
  resolved: 'No longer pending'
}

// The body of a follow-request notification: the actor handle plus Approve /
// Reject actions. The "<name> requested to follow you" headline lives in
// NotificationItem, so the row always reads as a follow request even before the
// actions. When the request is no longer pending (already accepted, rejected,
// or withdrawn) the actions are replaced by a status label so the row never
// invites an action that would just 404.
export const FollowRequestNotification: FC<Props> = ({
  account,
  initialStatus = 'pending'
}) => {
  const router = useRouter()
  const [status, setStatus] =
    useState<FollowRequestInitialStatus>(initialStatus)
  const [isLoading, setIsLoading] = useState(false)
  // A failure is said in the page's one Alert, above the list.
  const report = useReportNotificationFailure()
  const failureKey = `follow-request:${account.id}`
  // Synchronous re-entrancy lock. Accept and Reject are mutually exclusive, and
  // `disabled={isLoading}` already blocks the buttons once React re-renders;
  // this ref additionally rejects a second call dispatched in the same tick
  // (before the disabled state applies), since the isLoading closure is stale
  // there. It is not React state because it must update synchronously.
  const pendingRef = useRef(false)

  const respond = async (action: 'accept' | 'reject') => {
    if (pendingRef.current) return
    pendingRef.current = true
    setIsLoading(true)
    report(failureKey, null)
    try {
      // Send the Mastodon Account id verbatim (a publicId, or the legacy
      // `urlToId` form on a pre-backfill row), matching what a Mastodon client
      // would send; the route resolves either, and still accepts a raw URL.
      const ok =
        action === 'accept'
          ? await acceptFollowRequest({ id: account.id })
          : await rejectFollowRequest({ id: account.id })
      if (!ok) throw new Error('request failed')
      setStatus(action === 'accept' ? 'accepted' : 'rejected')
      router.refresh()
    } catch {
      report(failureKey, {
        message: `Couldn't ${action === 'accept' ? 'approve' : 'reject'} @${account.acct}'s follow request.`,
        onRetry: () => void respond(action)
      })
    } finally {
      setIsLoading(false)
      pendingRef.current = false
    }
  }

  return (
    <div className="mt-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="truncate text-sm text-muted-foreground">
          @{account.acct}
        </span>
        {status === 'pending' ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="sm"
              onClick={() => respond('accept')}
              disabled={isLoading}
            >
              Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => respond('reject')}
              disabled={isLoading}
            >
              Reject
            </Button>
          </div>
        ) : (
          <span
            className={cn(
              'shrink-0 text-sm font-medium',
              status === 'accepted'
                ? 'text-success-text'
                : 'text-muted-foreground'
            )}
          >
            {STATUS_LABEL[status]}
          </span>
        )}
      </div>
    </div>
  )
}
