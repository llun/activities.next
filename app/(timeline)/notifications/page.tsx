import { Bell } from 'lucide-react'
import { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { PageHeader, PageSubnavProvider } from '@/lib/components/page-header'
import { PageRefreshButton } from '@/lib/components/page-refresh-button'
import { Pagination } from '@/lib/components/pagination/Pagination'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Button } from '@/lib/components/ui/button'
import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { isActorActiveAdmin } from '@/lib/services/guards/accountState'
import { groupNotifications } from '@/lib/services/notifications/groupNotifications'
import { notificationExcludeTypesFor } from '@/lib/services/notifications/viewerNotificationTypes'
import { prepareStatusForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import type { NotificationType } from '@/lib/types/database/operations'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { NotificationFailuresProvider } from './NotificationFailures'
import { NotificationsList } from './NotificationsList'
import { UnreadMarksProvider } from './UnreadMarks'
import { resolveAdminReport } from './adminReport'
import { resolveBlueskyEditNotShown } from './blueskyEditNotShown'
import { MarkAllReadButton } from './components/MarkAllReadButton'
import {
  NotificationFilterTabs,
  type NotificationTab
} from './components/NotificationFilterTabs'
import { resolveFailedBlueskyReply } from './failedBlueskyReply'
import { resolveFollowBackStatus } from './followBackStatus'
import { resolveFollowRequestStatus } from './followRequestStatus'
import { getNotificationIds } from './notificationIds'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Notifications'
}

const ITEMS_PER_PAGE = 25
// Mastodon's "Mentions" tab covers both mentions and replies.
const MENTION_TYPES: NotificationType[] = ['mention', 'reply']

interface Props {
  searchParams: Promise<{ page?: string; type?: string }>
}

const Page = async ({ searchParams }: Props) => {
  const { host } = getConfig()
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor) {
    return redirect('/auth/signin')
  }

  const params = await searchParams
  const tab: NotificationTab = params.type === 'mentions' ? 'mentions' : 'all'
  const types = tab === 'mentions' ? MENTION_TYPES : undefined
  // Guard against missing / non-numeric / out-of-range `?page=` values, which
  // would otherwise produce a NaN or negative offset.
  const parsedPage = parseInt(params.page ?? '1', 10)
  const currentPage =
    Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1
  const offset = (currentPage - 1) * ITEMS_PER_PAGE

  // Report rows are left out for a viewer who is not an admin now, so the page
  // count and the sidebar's unread count agree with what is listed.
  const isAdmin = isActorActiveAdmin(actor)
  const excludeTypes = notificationExcludeTypesFor(actor)
  const [notifications, totalCount] = await Promise.all([
    database.getNotifications({
      actorId: actor.id,
      limit: ITEMS_PER_PAGE,
      offset,
      types,
      excludeTypes
    }),
    database.getNotificationsCount({ actorId: actor.id, types, excludeTypes })
  ])

  const totalPages = Math.ceil(totalCount / ITEMS_PER_PAGE)

  // Group notifications by groupKey
  const groupedNotifications = groupNotifications(notifications)

  // Transform to include account and status data
  const notificationsWithData = await Promise.all(
    groupedNotifications.map(async (notification) => {
      const account = await database.getMastodonActorFromId({
        id: notification.sourceActorId
      })

      let status = null
      if (notification.statusId) {
        const [loadedStatus] = await database.getStatusesByIds({
          statusIds: [notification.statusId],
          visibleToActorId: actor.id,
          withReplies: false
        })
        status = loadedStatus ? prepareStatusForWeb(loadedStatus, host) : null
      }

      // For follow_request rows, resolve the live follow state so an already
      // handled request (accepted, rejected, or withdrawn) never offers stale
      // Approve / Reject actions.
      const followRequestStatus =
        notification.type === 'follow_request'
          ? await resolveFollowRequestStatus(database, notification, actor.id)
          : undefined
      // For follow rows, whether this viewer already follows them, so
      // "Follow back" is offered only when it would do something.
      const followBackStatus =
        notification.type === 'follow'
          ? await resolveFollowBackStatus(
              database,
              actor.id,
              notification.sourceActorId
            )
          : undefined
      const failedBlueskyReply = await resolveFailedBlueskyReply(
        database,
        notification,
        actor.id
      )
      const blueskyEditNotShown = await resolveBlueskyEditNotShown(
        database,
        notification,
        actor.id
      )
      const adminReport = await resolveAdminReport(
        database,
        notification,
        isAdmin
      )

      return {
        ...notification,
        account,
        status,
        followRequestStatus,
        followBackStatus,
        failedBlueskyReply,
        blueskyEditNotShown,
        adminReport
      }
    })
  )

  // The ids the server still has unread in the loaded feed (expanded to grouped
  // ids): what Mark all read sends, and the rows that arrive marked unread. The
  // global unread total is surfaced on the sidebar bell instead.
  const unreadIds = Array.from(
    new Set(
      notificationsWithData
        .filter((notification) => !notification.isRead)
        .flatMap(getNotificationIds)
    )
  )

  return (
    <NotificationFailuresProvider>
      <UnreadMarksProvider unreadIds={unreadIds}>
        <PageSubnavProvider subnav={<NotificationFilterTabs active={tab} />}>
          <PageHeader
            title="Notifications"
            description="Recent follows, replies, mentions and activity updates."
            actions={
              <MarkAllReadButton
                rowIds={notificationsWithData.map(getNotificationIds)}
                unreadIds={unreadIds}
              />
            }
            mobileBarActions={
              <PageRefreshButton accessibleName="Refresh notifications" />
            }
          />

          <div className="space-y-4 pt-4">
            {notificationsWithData.length === 0 ? (
              <EmptyState
                icon={Bell}
                title="You're all caught up"
                action={
                  tab === 'mentions' ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href="/notifications">Show all notifications</Link>
                    </Button>
                  ) : undefined
                }
              >
                {tab === 'mentions'
                  ? 'No mentions or replies yet.'
                  : 'New activity will show up here.'}
              </EmptyState>
            ) : (
              <>
                <NotificationsList
                  notifications={notificationsWithData}
                  host={host}
                  currentTime={Date.now()}
                />

                {totalPages > 1 && (
                  <Pagination
                    currentPage={currentPage}
                    totalPages={totalPages}
                    basePath="/notifications"
                    query={
                      tab === 'mentions' ? { type: 'mentions' } : undefined
                    }
                  />
                )}
              </>
            )}
          </div>
        </PageSubnavProvider>
      </UnreadMarksProvider>
    </NotificationFailuresProvider>
  )
}

export default Page
