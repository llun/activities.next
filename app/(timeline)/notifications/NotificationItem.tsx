'use client'

import { formatDistance } from 'date-fns/formatDistance'
import Link from 'next/link'
import { ReactNode, useEffect, useRef } from 'react'

import type { AdminReportNotice } from '@/app/(timeline)/notifications/adminReport'
import type { BlueskyEditNotShown } from '@/app/(timeline)/notifications/blueskyEditNotShown'
import type { FailedBlueskyReply } from '@/app/(timeline)/notifications/failedBlueskyReply'
import { getNotificationStatusPath } from '@/app/(timeline)/notifications/getNotificationStatusPath'
import {
  type FollowBackStatus,
  type FollowRequestInitialStatus,
  type NotificationWithAccount,
  hasStatusActor
} from '@/app/(timeline)/notifications/types'
import { ActorDisplayName } from '@/lib/components/actors/ActorDisplayName'
import { BlueskyMark } from '@/lib/components/bluesky-mark'
import { FormattedTime } from '@/lib/components/formatted-time'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { Badge } from '@/lib/components/ui/badge'
import type { GroupedNotification } from '@/lib/services/notifications/groupNotifications'
import { getPollResultSummary } from '@/lib/services/polls/pollResult'
import type { Mastodon } from '@/lib/types/activitypub'
import type { Status } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import { formatCompactRelativeTime } from '@/lib/utils/formatDate'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

import { ActivityImportNotification } from './components/ActivityImportNotification'
import { BlueskyEditNotShownNotification } from './components/BlueskyEditNotShownNotification'
import {
  FailedBlueskyReplyNotification,
  failedBlueskyWriteVerb
} from './components/FailedBlueskyReplyNotification'
import { FollowNotification } from './components/FollowNotification'
import { FollowRequestNotification } from './components/FollowRequestNotification'
import { NotificationTypeBadge } from './components/NotificationTypeBadge'
import { StatusNotification } from './components/StatusNotification'
import {
  NOTIFICATION_TYPE_CONFIG,
  type NotificationTypeConfig,
  OWN_POLL_ENDED_VERB,
  getGroupedName,
  getInitials
} from './notificationConfig'
import { getNotificationIds } from './notificationIds'

interface Props {
  notification: GroupedNotification & {
    account: Mastodon.Account | null
    status?: Status | null
    // For follow_request rows: the server-resolved state of the request, so an
    // already-handled request never renders stale Approve / Reject actions.
    followRequestStatus?: FollowRequestInitialStatus
    // For follow rows: whether the viewer already follows them back.
    followBackStatus?: FollowBackStatus
    // For bluesky_reply_failed rows: the reply's text and the reason.
    failedBlueskyReply?: FailedBlueskyReply
    // For bluesky_edit_not_shown rows: why Bluesky kept the earlier version and
    // where that version is.
    blueskyEditNotShown?: BlueskyEditNotShown
    // For admin_report rows: the report's target, summary and admin page,
    // resolved only while the viewer is still an admin.
    adminReport?: AdminReportNotice
  }
  host: string
  // Whether the server has it read; an unread row is observed until it is seen.
  isRead: boolean
  // Whether the row looks unread, which outlasts `isRead` (see UnreadMarks).
  isMarkedUnread?: boolean
  currentTime: number
  observeElement: (element: HTMLElement | null) => void
}

const UNAVAILABLE = 'This notification is no longer available.'

export const NotificationItem = ({
  notification,
  host,
  isRead,
  isMarkedUnread = !isRead,
  currentTime,
  observeElement
}: Props) => {
  const elementRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (elementRef.current && !isRead) {
      observeElement(elementRef.current)
    }
  }, [observeElement, isRead])

  const cfg: NotificationTypeConfig | undefined =
    NOTIFICATION_TYPE_CONFIG[notification.type]
  const account = notification.account
  const withAccount: NotificationWithAccount | null = account
    ? { ...notification, account, status: notification.status ?? null }
    : null

  // The compact time a post header shows ("2h"), spelled out for a screen
  // reader; both come from `currentTime`, so server and browser agree.
  const compactCreatedAt = formatCompactRelativeTime(
    notification.createdAt,
    currentTime
  )
  const relativeCreatedAt = formatDistance(
    new Date(notification.createdAt),
    currentTime,
    { addSuffix: true }
  )

  // Line 1 (the notification text), the per-kind body below it, and the
  // whole-row link to the subject post (when there is one).
  let line1: ReactNode = (
    <span className="text-muted-foreground">{UNAVAILABLE}</span>
  )
  let body: ReactNode = null
  // The whole-row overlay's href. Usually the subject post, but a `plain` row
  // has no post and points at the surface it is about instead.
  let statusPath: string | null = null
  // Status rows and `plain` rows have no inner link of their own, so their
  // whole-row overlay must be reachable by keyboard / assistive tech. Activity
  // imports expose a "View" link, so their overlay stays decorative
  // (aria-hidden) to avoid a redundant tab stop.
  let overlayAccessible = false

  if (cfg && withAccount) {
    const acc = withAccount.account
    const name = acc.display_name || acc.username
    // Every row about someone reads "<Name> <verb>", the name a link to them.
    const nameLink = (
      <Link
        href={`/@${acc.acct}`}
        prefetch={false}
        // What Enter opens in a row with no post of its own; the whole-row
        // link, earlier in the row, comes first where there is one.
        data-open-post=""
        className="font-semibold text-foreground hover:underline"
      >
        <ActorDisplayName
          name={getGroupedName(name, notification.groupedCount)}
          emojis={acc.emojis}
        />
      </Link>
    )

    if (cfg.kind === 'status') {
      // An emoji reaction names the emoji it was made with; every other status
      // type just states the verb.
      const verb =
        notification.type === 'emoji_reaction' && notification.reactionName
          ? `reacted with ${notification.reactionName} to your post`
          : cfg.verb
      const withStatus = hasStatusActor(withAccount) ? withAccount : null
      // A notification about a Bluesky post (a like or repost of the copy of
      // a post, a reply from Bluesky) came from Bluesky; it shows and opens
      // that post, so it carries the same mark the post does. The mark is
      // held to the verb's last word: never alone on a wrapped row.
      const lastWord = verb.lastIndexOf(' ') + 1
      line1 = (
        <span className="text-muted-foreground">
          {nameLink}{' '}
          {withStatus?.status.network === 'bluesky' ? (
            <>
              {verb.slice(0, lastWord)}
              <span className="whitespace-nowrap">
                {verb.slice(lastWord)}{' '}
                <BlueskyMark className="align-[-0.125em]" />
              </span>
            </>
          ) : (
            verb
          )}
        </span>
      )
      if (withStatus) {
        statusPath = getNotificationStatusPath(withStatus.status)
        overlayAccessible = true
        body = (
          <StatusNotification
            host={host}
            notification={withStatus}
            emphasizePreview={
              notification.type === 'mention' ||
              notification.type === 'reply' ||
              notification.type === 'status'
            }
          />
        )
      } else {
        body = (
          <p className="mt-1.5 text-sm text-muted-foreground">
            This post is no longer available.
          </p>
        )
      }
    } else if (cfg.kind === 'poll') {
      // The row is about the poll, not its author, so line 1 is the event; the
      // author's avatar leads it. The author's own poll reads "Your poll".
      line1 = (
        <span className="font-semibold text-foreground">
          {notification.sourceActorId === notification.actorId
            ? OWN_POLL_ENDED_VERB
            : cfg.verb}
        </span>
      )
      const withStatus = hasStatusActor(withAccount) ? withAccount : null
      if (withStatus) {
        statusPath = getNotificationStatusPath(withStatus.status)
        overlayAccessible = true
        const poll = getActualStatus(withStatus.status)
        body = (
          <>
            <StatusNotification
              host={host}
              notification={withStatus}
              emphasizePreview={false}
            />
            {poll.type === 'Poll' && (
              <p className="mt-1 text-sm text-foreground">
                {getPollResultSummary({
                  choices: poll.choices,
                  pollType: poll.pollType,
                  votersCount: poll.votersCount
                })}
              </p>
            )}
          </>
        )
      } else {
        body = (
          <p className="mt-1.5 text-sm text-muted-foreground">
            This poll is no longer available.
          </p>
        )
      }
    } else if (cfg.kind === 'report') {
      const report = notification.adminReport
      line1 = (
        <span className="text-muted-foreground">
          {nameLink} {cfg.verb}{' '}
          {report ? (
            <span className="font-semibold text-foreground">
              {report.targetHandle}
            </span>
          ) : (
            'an account'
          )}{' '}
          <Badge tone="gray" className="align-[0.0625em]">
            Admin
          </Badge>
        </span>
      )
      if (report) {
        statusPath = report.href
        overlayAccessible = true
        body = (
          <p className="mt-1 text-sm text-muted-foreground">{report.summary}</p>
        )
      } else {
        body = (
          <p className="mt-1.5 text-sm text-muted-foreground">
            This report is no longer available.
          </p>
        )
      }
    } else if (cfg.kind === 'relationship') {
      line1 = (
        <span className="text-muted-foreground">
          {nameLink} {cfg.verb}
        </span>
      )
      if (notification.type === 'follow') {
        body = (
          <FollowNotification
            account={acc}
            initialStatus={notification.followBackStatus}
          />
        )
      } else if (notification.type === 'follow_request') {
        body = (
          <FollowRequestNotification
            // Re-key on the server-resolved status so a request handled
            // elsewhere (and surfaced on a soft refresh) re-seeds the row
            // instead of keeping the mount-time state. This NotificationItem is
            // already keyed by notification.id upstream, so keying by id here
            // would never reset; the resolved status is what must reset it.
            key={notification.followRequestStatus ?? 'pending'}
            account={acc}
            initialStatus={notification.followRequestStatus}
          />
        )
      }
    } else if (cfg.kind === 'plain') {
      // A notice about the account's own data. It carries no status by design,
      // so it must not go through the 'system' branch below — that one reads a
      // missing status as a DELETED one and would tell every gear reminder that
      // "This imported activity is no longer available."
      //
      // The row links to the gear list rather than the specific gear: the
      // notification record has no room for the gear id. The email that
      // accompanies it does deep-link to the gear.
      line1 = <span className="font-semibold text-foreground">{cfg.verb}</span>
      statusPath = '/fitness/gear'
      overlayAccessible = true
    } else if (cfg.kind === 'reply_failed') {
      // Self-addressed like 'plain'; its status is the post the reply
      // answered (or quoted), which the row opens when it is still here.
      line1 = (
        <span className="font-semibold text-foreground">
          {failedBlueskyWriteVerb(notification.failedBlueskyReply, cfg.verb)}
        </span>
      )
      const withStatus = hasStatusActor(withAccount) ? withAccount : null
      if (withStatus) {
        statusPath = getNotificationStatusPath(withStatus.status)
        overlayAccessible = true
      }
      body = (
        <FailedBlueskyReplyNotification
          reply={notification.failedBlueskyReply}
        />
      )
    } else if (cfg.kind === 'edit_not_shown') {
      // Self-addressed like 'reply_failed'; the status is the edited post,
      // which the row opens and quotes.
      line1 = <span className="font-semibold text-foreground">{cfg.verb}</span>
      const withStatus = hasStatusActor(withAccount) ? withAccount : null
      if (withStatus) {
        statusPath = getNotificationStatusPath(withStatus.status)
        overlayAccessible = true
      }
      body = (
        <BlueskyEditNotShownNotification
          host={host}
          notification={withAccount}
          edit={notification.blueskyEditNotShown}
        />
      )
    } else {
      line1 = <span className="font-semibold text-foreground">{cfg.verb}</span>
      const withStatus = hasStatusActor(withAccount) ? withAccount : null
      if (withStatus) {
        statusPath = getNotificationStatusPath(withStatus.status)
        body = (
          <ActivityImportNotification host={host} notification={withStatus} />
        )
      } else {
        body = (
          <p className="mt-1.5 text-sm text-muted-foreground">
            This imported activity is no longer available.
          </p>
        )
      }
    }
  }

  const showBadge = Boolean(cfg && withAccount)
  // One row shape: the person's avatar leads a row about someone, with the
  // kind's glyph on its corner; a notice about the account's own data (gear,
  // a failed reply, an import) leads with the glyph alone.
  const leadingAccount =
    cfg &&
    account &&
    (cfg.kind === 'status' ||
      cfg.kind === 'relationship' ||
      cfg.kind === 'poll' ||
      cfg.kind === 'report')
      ? account
      : null
  // A `plain` row is self-addressed, so its account IS the recipient — naming
  // them would have a screen reader announce "Alice Wonder Your gear is due for
  // service" for a row whose visible text is just the verb. Its overlay is also
  // the row's only focusable element, so that label is all assistive tech gets.
  const overlayLabel =
    !cfg || !account
      ? UNAVAILABLE
      : cfg.kind === 'poll'
        ? notification.sourceActorId === notification.actorId
          ? OWN_POLL_ENDED_VERB
          : cfg.verb
        : cfg.kind === 'report' && notification.adminReport
          ? `${account.display_name || account.username} reported ${notification.adminReport.targetHandle}`
          : cfg.kind === 'reply_failed'
            ? failedBlueskyWriteVerb(notification.failedBlueskyReply, cfg.verb)
            : cfg.kind === 'plain' || cfg.kind === 'edit_not_shown'
              ? cfg.verb
              : `${getGroupedName(account.display_name || account.username, notification.groupedCount)} ${cfg.verb}`

  return (
    <div
      ref={elementRef}
      data-notification-id={notification.id}
      data-grouped-ids={getNotificationIds(notification).join(',')}
      // A stop for the `j` and `k` shortcuts, and what it is announced as.
      data-post-row={notification.id}
      data-post-label={
        isMarkedUnread ? `Unread: ${overlayLabel}` : overlayLabel
      }
      className={cn(
        'relative border-l-[3px] px-4 py-3.5 transition-colors',
        isMarkedUnread
          ? 'border-l-primary bg-primary/[0.04] hover:bg-primary/[0.06]'
          : 'border-l-transparent hover:bg-muted/40'
      )}
    >
      {isMarkedUnread && <span className="sr-only">Unread</span>}
      {statusPath &&
        // Whole-row link to whatever the row is about — the subject post, or
        // the gear page for a `plain` row. For those two it is the only link,
        // so it stays focusable; activity-import rows have an explicit "View"
        // link, so theirs is hidden from the tab order / SR to avoid a
        // duplicate stop while keeping the full-row mouse target.
        (overlayAccessible ? (
          <Link
            href={statusPath}
            prefetch={false}
            data-open-post=""
            aria-label={overlayLabel}
            className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          />
        ) : (
          <Link
            href={statusPath}
            prefetch={false}
            data-open-post=""
            aria-hidden="true"
            tabIndex={-1}
            className="absolute inset-0"
          />
        ))}
      <div
        className={cn(
          'relative z-10 flex gap-3',
          // Neutralise pointer events only when the overlay link is present, so
          // it catches clicks on empty areas while inner links / buttons stay
          // interactive. Without an overlay (relationship rows) leave normal
          // pointer behaviour and text selection.
          statusPath &&
            'pointer-events-none [&_a]:pointer-events-auto [&_button]:pointer-events-auto'
        )}
      >
        {leadingAccount ? (
          <span className="relative size-10 shrink-0">
            <Avatar className="size-10">
              {leadingAccount.avatar && (
                <AvatarImage
                  src={leadingAccount.avatar}
                  alt=""
                  className="object-cover"
                />
              )}
              <AvatarFallback className="text-xs font-semibold">
                {getInitials(
                  leadingAccount.display_name || leadingAccount.username
                )}
              </AvatarFallback>
            </Avatar>
            {/* The badge's fill is a tint, so an opaque backing keeps the
                avatar from showing through it. */}
            <span className="absolute -right-1 -bottom-1 rounded-md bg-background ring-2 ring-background">
              <NotificationTypeBadge
                type={notification.type}
                className="size-5 [&_svg]:size-3"
              />
            </span>
          </span>
        ) : showBadge ? (
          <NotificationTypeBadge type={notification.type} />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 text-sm leading-snug">{line1}</div>
            <FormattedTime
              value={notification.createdAt}
              format="dateTime"
              className="shrink-0 whitespace-nowrap text-xs text-muted-foreground"
            >
              <span aria-hidden="true">{compactCreatedAt}</span>
              <span className="sr-only">{relativeCreatedAt}</span>
            </FormattedTime>
          </div>
          {body}
        </div>
      </div>
    </div>
  )
}
