'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef } from 'react'

import type { AdminReportNotice } from '@/app/(timeline)/notifications/adminReport'
import type { BlueskyEditNotShown } from '@/app/(timeline)/notifications/blueskyEditNotShown'
import type { FailedBlueskyReply } from '@/app/(timeline)/notifications/failedBlueskyReply'
import type {
  FollowBackStatus,
  FollowRequestInitialStatus
} from '@/app/(timeline)/notifications/types'
import { markNotificationsRead } from '@/lib/client'
import { useIsPostHidden } from '@/lib/components/preferences/usePostModeration'
import { Frame } from '@/lib/components/surface/Frame'
import type { GroupedNotification } from '@/lib/services/notifications/groupNotifications'
import type { Mastodon } from '@/lib/types/activitypub'
import type { Status } from '@/lib/types/domain/status'

import {
  NotificationFailureAlert,
  NotificationFailuresProvider,
  useReportNotificationFailure
} from './NotificationFailures'
import { NotificationItem } from './NotificationItem'
import { useUnreadMarks } from './UnreadMarks'
import { getNotificationIds } from './notificationIds'

interface NotificationWithData extends GroupedNotification {
  account: Mastodon.Account | null
  status?: Status | null
  followRequestStatus?: FollowRequestInitialStatus
  followBackStatus?: FollowBackStatus
  failedBlueskyReply?: FailedBlueskyReply
  blueskyEditNotShown?: BlueskyEditNotShown
  adminReport?: AdminReportNotice
}

interface Props {
  notifications: NotificationWithData[]
  host: string
  currentTime: number
}

const MARK_READ_KEY = 'mark-read'
const MARK_READ_FAILURE = 'Notifications could not be marked as read.'

export const NotificationsList = (props: Props) => (
  <NotificationFailuresProvider>
    <NotificationsListBody {...props} />
  </NotificationFailuresProvider>
)

const NotificationsListBody = ({ notifications, host, currentTime }: Props) => {
  const router = useRouter()
  const reportFailure = useReportNotificationFailure()
  // A notification about a post this viewer's label settings hide is left out.
  const isPostHidden = useIsPostHidden()
  const { isMarked } = useUnreadMarks()
  // Rows already seen, so each is sent once. Being seen does not change how a
  // row looks: it keeps its unread mark until the reader leaves the page.
  const readNotificationsRef = useRef<Set<string>>(new Set())
  const observerRef = useRef<IntersectionObserver | null>(null)
  const timeoutRef = useRef<NodeJS.Timeout | null>(null)
  const pendingReadsRef = useRef<Set<string>>(new Set())
  // Whether the page's Alert is saying marking read failed, so a later
  // success takes it away.
  const markReadFailedRef = useRef(false)
  const retryRef = useRef<() => void>(() => {})
  // Store the callback in a ref so we can update it without recreating the observer
  const callbackRef = useRef<(entries: IntersectionObserverEntry[]) => void>(
    () => {}
  )

  // Ids with a request in flight. A flush or Retry sends only what is pending
  // and not already on its way, so no id is ever sent twice at once and a late
  // failure can only be about ids that really are still unmarked.
  const inFlightRef = useRef<Set<string>>(new Set())

  const sendPending = useCallback(async () => {
    const ids = Array.from(pendingReadsRef.current).filter(
      (id) => !inFlightRef.current.has(id)
    )
    if (ids.length === 0) return
    ids.forEach((id) => inFlightRef.current.add(id))

    const didMark = await markNotificationsRead({ notificationIds: ids }).catch(
      () => false
    )
    ids.forEach((id) => inFlightRef.current.delete(id))

    if (!didMark) {
      if (ids.some((id) => pendingReadsRef.current.has(id))) {
        markReadFailedRef.current = true
        reportFailure(MARK_READ_KEY, {
          message: MARK_READ_FAILURE,
          onRetry: () => retryRef.current()
        })
      }
      return
    }
    ids.forEach((id) => pendingReadsRef.current.delete(id))
    if (pendingReadsRef.current.size === 0 && markReadFailedRef.current) {
      markReadFailedRef.current = false
      reportFailure(MARK_READ_KEY, null)
    }
    // Refresh the layout to update the notification badge count
    router.refresh()
  }, [reportFailure, router])

  const debouncedMarkAsRead = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current)
    }

    timeoutRef.current = setTimeout(() => {
      void sendPending()
    }, 1000)
  }, [sendPending])

  // The failed ids stay pending until a request succeeds, so Retry needs no
  // state of its own. The alert goes away on press and comes back only if this
  // attempt fails.
  const retryMarkAsRead = useCallback(() => {
    markReadFailedRef.current = false
    void sendPending()
  }, [sendPending])
  useEffect(() => {
    retryRef.current = retryMarkAsRead
  }, [retryMarkAsRead])

  // Update the callback ref whenever dependencies change
  useEffect(() => {
    callbackRef.current = (entries: IntersectionObserverEntry[]) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          const notificationId = entry.target.getAttribute(
            'data-notification-id'
          )
          const groupedIdsAttr = entry.target.getAttribute('data-grouped-ids')
          if (
            notificationId &&
            !readNotificationsRef.current.has(notificationId)
          ) {
            readNotificationsRef.current.add(notificationId)

            // Add all grouped IDs to pending reads
            if (groupedIdsAttr) {
              const groupedIds = groupedIdsAttr.split(',')
              groupedIds.forEach((id) => pendingReadsRef.current.add(id))
            } else {
              pendingReadsRef.current.add(notificationId)
            }
            debouncedMarkAsRead()
          }
        }
      })
    }
  }, [debouncedMarkAsRead])

  // Create observer once and keep it stable
  const getOrCreateObserver = useCallback(() => {
    if (!observerRef.current) {
      observerRef.current = new IntersectionObserver(
        (entries) => callbackRef.current(entries),
        { threshold: 0.5 }
      )
    }
    return observerRef.current
  }, [])

  useEffect(() => {
    return () => {
      if (observerRef.current) {
        observerRef.current.disconnect()
        observerRef.current = null
      }
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current)
      }
    }
  }, [])

  const observeElement = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return
      const observer = getOrCreateObserver()
      observer.observe(element)
    },
    [getOrCreateObserver]
  )

  return (
    <div className="space-y-3">
      <NotificationFailureAlert />
      <Frame divided className="overflow-hidden">
        {notifications
          .filter(
            (notification) =>
              !notification.status || !isPostHidden(notification.status)
          )
          .map((notification) => (
            <NotificationItem
              key={notification.id}
              notification={notification}
              host={host}
              isRead={notification.isRead}
              isMarkedUnread={isMarked(getNotificationIds(notification))}
              currentTime={currentTime}
              observeElement={observeElement}
            />
          ))}
      </Frame>
    </div>
  )
}
