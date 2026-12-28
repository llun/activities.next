/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { type ComponentProps } from 'react'

import { PostModerationProvider } from '@/lib/components/preferences/PostModerationContext'
import { stopAndPressEnter } from '@/lib/components/shortcuts/stopAndPressEnter.testUtils'
import { Mastodon } from '@/lib/types/activitypub'
import { StatusNote, StatusType } from '@/lib/types/domain/status'

import { NotificationItem } from './NotificationItem'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => '/notifications'
}))

const currentTime = new Date('2026-05-10T09:19:26.175Z').getTime()
type NotificationItemNotification = ComponentProps<
  typeof NotificationItem
>['notification']

const account: Mastodon.Account = {
  id: 'https://llun.social/users/ride',
  username: 'ride',
  acct: 'ride@llun.social',
  url: 'https://llun.social/@ride',
  uri: 'https://llun.social/users/ride',
  display_name: 'Ride',
  note: '',
  avatar: '',
  avatar_static: '',
  avatar_description: '',
  header: '',
  header_static: '',
  header_description: '',
  roles: [],
  indexable: false,
  hide_collections: false,
  noindex: false,
  locked: false,
  source: {
    note: '',
    fields: [],
    privacy: 'public',
    sensitive: false,
    language: 'en',
    attribution_domains: [],
    follow_requests_count: 0
  },
  fields: [],
  emojis: [],
  bot: false,
  group: false,
  discoverable: true,
  created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: '2026-05-10',
  statuses_count: 1,
  followers_count: 0,
  following_count: 0
}

const accountWithAvatar: Mastodon.Account = {
  ...account,
  avatar: 'https://llun.social/avatar.png',
  avatar_static: 'https://llun.social/avatar.png'
}

const status: StatusNote = {
  id: 'https://llun.social/users/ride/statuses/activity-1',
  actorId: 'https://llun.social/users/ride',
  actor: {
    id: 'https://llun.social/users/ride',
    username: 'ride',
    domain: 'llun.social',
    name: 'Ride',
    followersUrl: 'https://llun.social/users/ride/followers',
    inboxUrl: 'https://llun.social/users/ride/inbox',
    sharedInboxUrl: 'https://llun.social/inbox',
    followingCount: 0,
    followersCount: 0,
    statusCount: 1,
    lastStatusAt: null,
    createdAt: currentTime
  },
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://llun.social/@ride/activity-1',
  text: 'Morning Ride\n20.6 km in 53:09 https://www.strava.com/activities/123',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: []
}

const renderNotificationItem = (
  notification: Partial<NotificationItemNotification> &
    Pick<NotificationItemNotification, 'id' | 'type'>
) => {
  return renderNotificationItemWithOptions(notification)
}

const renderNotificationItemWithOptions = (
  notification: Partial<NotificationItemNotification> &
    Pick<NotificationItemNotification, 'id' | 'type'>,
  options: {
    isRead?: boolean
    observeElement?: (element: HTMLElement | null) => void
  } = {}
) => {
  const fullNotification: NotificationItemNotification = {
    actorId: 'https://llun.social/users/llun',
    sourceActorId: account.id,
    isRead: true,
    filtered: false,
    createdAt: currentTime,
    updatedAt: currentTime,
    account,
    ...notification
  }
  return render(
    <NotificationItem
      notification={fullNotification}
      host="llun.social"
      isRead={options.isRead ?? true}
      currentTime={currentTime}
      observeElement={options.observeElement ?? vi.fn()}
    />
  )
}

// The whole-row overlay link is the only `<a>` styled absolute inset-0.
const overlayLink = (container: HTMLElement) =>
  container.querySelector('a.absolute')

describe('NotificationItem', () => {
  it('shows the compact time a post header shows, spelled out for a screen reader', () => {
    const { container } = renderNotificationItem({
      id: 'notification-time',
      type: 'like',
      statusId: status.id,
      createdAt: currentTime - 2 * 60 * 60 * 1000,
      status
    })

    const time = container.querySelector('time')
    expect(time).toHaveAttribute('datetime', '2026-05-10T07:19:26.175Z')
    expect(time).toHaveAttribute('title', '10 May 2026, 07:19')
    expect(time).toHaveClass('font-mono', 'tabular-nums')
    expect(time?.querySelector('[aria-hidden="true"]')).toHaveTextContent(
      /^2h$/
    )
    expect(time?.querySelector('.sr-only')).toHaveTextContent(
      'about 2 hours ago'
    )
  })

  it.each([
    ['like', 'liked your post'],
    ['reblog', 'reposted your post'],
    ['mention', 'mentioned you'],
    ['reply', 'replied to your post']
  ] as const)(
    'renders the %s verb on line 1 with the actor and quoted post below',
    (type, verb) => {
      renderNotificationItem({
        id: `notification-${type}`,
        actorId: 'https://llun.social/users/llun',
        type,
        sourceActorId: account.id,
        statusId: status.id,
        isRead: true,
        createdAt: currentTime,
        updatedAt: currentTime,
        account,
        status
      })

      expect(screen.getByText(verb)).toBeInTheDocument()
      // Actor name on its own line, linking to the profile.
      expect(screen.getByRole('link', { name: 'Ride' })).toHaveAttribute(
        'href',
        '/@ride@llun.social'
      )
      // The quoted subject post.
      expect(screen.getByText(/Morning Ride/)).toBeInTheDocument()
    }
  )

  it('renders a type badge glyph for each notification', () => {
    const { container } = renderNotificationItem({
      id: 'notification-badge',
      actorId: 'https://llun.social/users/llun',
      type: 'like',
      sourceActorId: account.id,
      statusId: status.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account,
      status
    })

    expect(
      container.querySelector('span[aria-hidden="true"] svg')
    ).toBeInTheDocument()
  })

  it.each([
    ['like', 'liked your post'],
    ['reply', 'replied to your post'],
    ['mention', 'mentioned you'],
    ['reblog', 'reposted your post']
  ] as const)(
    'collapses grouped %s notifications onto the actor line',
    (type, verb) => {
      renderNotificationItem({
        id: `notification-${type}`,
        actorId: 'https://llun.social/users/llun',
        type,
        sourceActorId: account.id,
        statusId: status.id,
        isRead: true,
        createdAt: currentTime,
        updatedAt: currentTime,
        account,
        status,
        groupedCount: 3
      })

      expect(screen.getByText(verb)).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'Ride and 2 others' })
      ).toBeInTheDocument()
    }
  )

  it('renders a follow notification with inline text and a follow-back action', () => {
    renderNotificationItem({
      id: 'notification-follow',
      actorId: 'https://llun.social/users/llun',
      type: 'follow',
      sourceActorId: account.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account
    })

    expect(screen.getByText(/followed you/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ride' })).toHaveAttribute(
      'href',
      '/@ride@llun.social'
    )
    expect(screen.getByText('@ride@llun.social')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Follow back' })
    ).toBeInTheDocument()
  })

  it('renders grouped follow notifications without grouped account data', () => {
    renderNotificationItem({
      id: 'notification-follow',
      actorId: 'https://llun.social/users/llun',
      type: 'follow',
      sourceActorId: account.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account,
      groupedCount: 3
    })

    expect(screen.getByText(/followed you/)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Ride and 2 others' })
    ).toBeInTheDocument()
  })

  // Regression: a follow request must always read as a follow request, with the
  // actor named, even before/without the action buttons (the old card showed an
  // empty avatar + buttons with no text).
  it('renders a follow-request notification with descriptive text and actions', () => {
    renderNotificationItem({
      id: 'notification-follow-request',
      actorId: 'https://llun.social/users/llun',
      type: 'follow_request',
      sourceActorId: account.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account
    })

    expect(screen.getByText(/requested to follow you/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ride' })).toHaveAttribute(
      'href',
      '/@ride@llun.social'
    )
    expect(screen.getByText('@ride@llun.social')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument()
  })

  // Regression: once a request is approved (the viewer follows back) the row must
  // stop offering Approve / Reject and read as already handled. The page resolves
  // the live follow status and forwards it as followRequestStatus.
  it('renders an already-approved follow request without actions', () => {
    renderNotificationItem({
      id: 'notification-follow-request-accepted',
      actorId: 'https://llun.social/users/llun',
      type: 'follow_request',
      sourceActorId: account.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account,
      followRequestStatus: 'accepted'
    })

    expect(screen.getByText(/requested to follow you/)).toBeInTheDocument()
    expect(screen.getByText('Approved')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Approve' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Reject' })
    ).not.toBeInTheDocument()
  })

  it('renders a resolved follow request without actions', () => {
    renderNotificationItem({
      id: 'notification-follow-request-resolved',
      actorId: 'https://llun.social/users/llun',
      type: 'follow_request',
      sourceActorId: account.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account,
      followRequestStatus: 'resolved'
    })

    expect(screen.getByText('No longer pending')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Approve' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Reject' })
    ).not.toBeInTheDocument()
  })

  // Regression: when a request is handled elsewhere and the page soft-refreshes
  // (e.g. the mark-as-read refresh), the row must re-seed from the new
  // server-resolved status rather than keep its mount-time 'pending' state. The
  // follow-request body is keyed by the resolved status so it remounts on change.
  it('re-seeds the follow-request row when the resolved status changes on refresh', () => {
    const followRequest = {
      id: 'notification-follow-request-reseed',
      actorId: 'https://llun.social/users/llun',
      type: 'follow_request' as const,
      sourceActorId: account.id,
      isRead: true,
      filtered: false,
      createdAt: currentTime,
      updatedAt: currentTime,
      account
    }

    const { rerender } = render(
      <NotificationItem
        notification={{ ...followRequest, followRequestStatus: 'pending' }}
        host="llun.social"
        isRead
        currentTime={currentTime}
        observeElement={vi.fn()}
      />
    )

    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()

    rerender(
      <NotificationItem
        notification={{ ...followRequest, followRequestStatus: 'accepted' }}
        host="llun.social"
        isRead
        currentTime={currentTime}
        observeElement={vi.fn()}
      />
    )

    expect(screen.getByText('Approved')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Approve' })
    ).not.toBeInTheDocument()
  })

  it('renders activity import notifications with the fitness card and a view link', () => {
    const { container } = renderNotificationItem({
      id: 'notification-activity-import',
      actorId: account.id,
      type: 'activity_import',
      sourceActorId: account.id,
      statusId: status.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account: accountWithAvatar,
      status: {
        ...status,
        sanitizedHtml:
          '<p>Morning Ride<br />20.6 km in 53:09 <a href="https://www.strava.com/activities/123" target="_blank" rel="noopener noreferrer">https://www.strava.com/activities/123</a></p>'
      }
    })

    expect(
      screen.getByText('Your fitness activity is ready')
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View activity' })).toHaveAttribute(
      'href',
      expect.stringContaining('/@ride@llun.social/')
    )
    expect(screen.getByText(/Morning Ride/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /strava.com/ })).toHaveAttribute(
      'href',
      'https://www.strava.com/activities/123'
    )
    // No nested anchors anywhere in the row.
    container.querySelectorAll('a').forEach((link) => {
      expect(link.querySelector('a')).toBeNull()
    })
    // System rows have no avatar image.
    expect(container.querySelector('img')).toBeNull()
  })

  it('renders a gear service reminder without the deleted-activity fallback', () => {
    // A gear reminder is self-addressed and carries no status BY DESIGN. Routed
    // through the activity-import branch it would read a missing status as a
    // deleted one and tell every reminder "This imported activity is no longer
    // available." — which is what shipped before this case existed.
    renderNotificationItem({
      id: 'notification-gear-service-due',
      actorId: account.id,
      type: 'gear_service_due',
      sourceActorId: account.id,
      isRead: false,
      createdAt: currentTime,
      updatedAt: currentTime,
      account
    })

    expect(screen.getByText('Your gear is due for service')).toBeInTheDocument()
    expect(
      screen.queryByText('This imported activity is no longer available.')
    ).not.toBeInTheDocument()
    // An exact name, not a substring: the row is self-addressed, so a label
    // built the usual way would read "Ride Your gear is due for service" —
    // announcing the recipient's own name back at them. A regex would match
    // both and guard nothing.
    expect(
      screen.getByRole('link', { name: 'Your gear is due for service' })
    ).toHaveAttribute('href', '/fitness/gear')
  })

  it('renders grouped activity import notifications with a latest-activity link', () => {
    renderNotificationItem({
      id: 'notification-activity-import',
      actorId: account.id,
      type: 'activity_import',
      sourceActorId: account.id,
      statusId: status.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account,
      status,
      groupedCount: 2,
      groupedIds: ['notification-1', 'notification-2']
    })

    expect(
      screen.getByText('Your fitness activity is ready')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'View latest activity' })
    ).toHaveAttribute('href', expect.stringContaining('/@ride@llun.social/'))
  })

  it.each([
    ['activity_import', 'This imported activity is no longer available.'],
    ['like', 'This post is no longer available.'],
    ['reply', 'This post is no longer available.'],
    ['mention', 'This post is no longer available.'],
    ['reblog', 'This post is no longer available.']
  ] as const)(
    'renders unavailable status text for stale %s notifications',
    (type, expectedText) => {
      renderNotificationItem({
        id: `notification-stale-${type}`,
        actorId: account.id,
        type,
        sourceActorId: account.id,
        statusId: status.id,
        isRead: true,
        createdAt: currentTime,
        updatedAt: currentTime,
        account,
        status: null
      })

      expect(screen.getByText(expectedText)).toBeInTheDocument()
    }
  )

  it('observes unread stale status-backed notifications so they can be marked read', () => {
    const observeElement = vi.fn()

    renderNotificationItemWithOptions(
      {
        id: 'notification-unread-stale',
        actorId: account.id,
        type: 'activity_import',
        sourceActorId: account.id,
        statusId: status.id,
        isRead: false,
        createdAt: currentTime,
        updatedAt: currentTime,
        account,
        status: null
      },
      {
        isRead: false,
        observeElement
      }
    )

    expect(
      screen.getByText('This imported activity is no longer available.')
    ).toBeInTheDocument()
    expect(observeElement).toHaveBeenCalledTimes(1)
    expect(observeElement.mock.calls[0][0]).toHaveAttribute(
      'data-notification-id',
      'notification-unread-stale'
    )
  })

  it.each(['like', 'reply'] as const)(
    'renders unavailable notification text for %s notifications with missing accounts',
    (type) => {
      renderNotificationItem({
        id: `notification-${type}`,
        actorId: account.id,
        type,
        sourceActorId: account.id,
        statusId: status.id,
        isRead: true,
        createdAt: currentTime,
        updatedAt: currentTime,
        account: null,
        status
      })

      expect(
        screen.getByText('This notification is no longer available.')
      ).toBeInTheDocument()
    }
  )

  it('renders unavailable notification text for unknown notification types', () => {
    renderNotificationItem({
      id: 'notification-unknown',
      actorId: account.id,
      type: 'unknown' as never,
      sourceActorId: account.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account
    })

    expect(
      screen.getByText('This notification is no longer available.')
    ).toBeInTheDocument()
  })

  it.each(['like', 'reply', 'mention', 'reblog'] as const)(
    'renders a focusable whole-row link to the status for %s notifications',
    (type) => {
      const { container } = renderNotificationItem({
        id: `notification-overlay-${type}`,
        actorId: 'https://llun.social/users/llun',
        type,
        sourceActorId: account.id,
        statusId: status.id,
        isRead: true,
        createdAt: currentTime,
        updatedAt: currentTime,
        account,
        status
      })

      const overlay = overlayLink(container)
      expect(overlay).not.toBeNull()
      // Status rows have no inner post link, so the overlay stays focusable.
      expect(overlay).not.toHaveAttribute('tabindex', '-1')
      expect(overlay).not.toHaveAttribute('aria-hidden', 'true')
      expect(overlay).toHaveAttribute(
        'href',
        expect.stringContaining('/@ride@llun.social/')
      )
    }
  )

  it('renders a hidden whole-row link for activity import notifications', () => {
    const { container } = renderNotificationItem({
      id: 'notification-overlay-activity',
      actorId: account.id,
      type: 'activity_import',
      sourceActorId: account.id,
      statusId: status.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account,
      status
    })

    const overlay = overlayLink(container)
    expect(overlay).not.toBeNull()
    // The explicit "View activity" link is the accessible target, so the
    // overlay is hidden from the tab order / assistive tech.
    expect(overlay).toHaveAttribute('tabindex', '-1')
    expect(overlay).toHaveAttribute('aria-hidden', 'true')
  })

  it('renders no whole-row overlay link for follow notifications', () => {
    const { container } = renderNotificationItem({
      id: 'notification-no-overlay-follow',
      actorId: 'https://llun.social/users/llun',
      type: 'follow',
      sourceActorId: account.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account
    })

    expect(overlayLink(container)).toBeNull()
  })

  it('renders no whole-row overlay link when the status is no longer available', () => {
    const { container } = renderNotificationItem({
      id: 'notification-overlay-stale',
      actorId: 'https://llun.social/users/llun',
      type: 'like',
      sourceActorId: account.id,
      statusId: status.id,
      isRead: true,
      createdAt: currentTime,
      updatedAt: currentTime,
      account,
      status: null
    })

    expect(overlayLink(container)).toBeNull()
  })

  it('renders a Bluesky notification with the handle@bsky.app profile link and post preview', () => {
    const bskyDid = `did:plc:${'b'.repeat(24)}`
    const bskyActorId = `https://bsky.app/profile/${bskyDid}`
    const bskyStatusId = `${bskyActorId}/post/3kreply`
    const bskyAccount: Mastodon.Account = {
      ...account,
      id: '01900000-0000-7000-8000-000000000001',
      username: 'alice.bsky.social',
      acct: 'alice.bsky.social@bsky.app',
      url: bskyActorId,
      uri: bskyActorId,
      display_name: 'Alice Bluesky',
      avatar: 'https://cdn.bsky.app/alice.jpg',
      avatar_static: 'https://cdn.bsky.app/alice.jpg'
    }
    const bskyStatus: StatusNote = {
      ...status,
      id: bskyStatusId,
      url: bskyStatusId,
      actorId: bskyActorId,
      actor: {
        ...status.actor!,
        id: bskyActorId,
        username: 'alice.bsky.social',
        domain: 'bsky.app',
        name: 'Alice Bluesky'
      },
      isLocalActor: false,
      network: 'bluesky',
      text: '<p>Nice post on Bluesky!</p>'
    }

    const { container } = renderNotificationItem({
      id: 'notification-bluesky-reply',
      actorId: 'https://llun.social/users/llun',
      type: 'reply',
      sourceActorId: bskyActorId,
      statusId: bskyStatusId,
      account: bskyAccount,
      status: bskyStatus
    })

    expect(
      screen.getByTitle('Bluesky').parentElement?.parentElement?.textContent
    ).toBe('Alice Bluesky replied to your post Bluesky')
    expect(screen.getByRole('link', { name: 'Alice Bluesky' })).toHaveAttribute(
      'href',
      '/@alice.bsky.social@bsky.app'
    )
    expect(screen.getByText(/Nice post on Bluesky!/)).toBeInTheDocument()
    expect(screen.getByTitle('Bluesky')).toBeInTheDocument()
    const overlay = overlayLink(container)
    expect(overlay).not.toBeNull()
    expect(overlay).toHaveAttribute(
      'href',
      expect.stringContaining('/@alice.bsky.social@bsky.app/')
    )
  })

  it('shows a like of the Bluesky copy of a post with the Bluesky mark and opens the copy', () => {
    const ownDid = `did:plc:${'m'.repeat(24)}`
    const ownBlueskyId = `https://bsky.app/profile/${ownDid}`
    const copyId = `${ownBlueskyId}/post/3kcopy`
    const copy: StatusNote = {
      ...status,
      id: copyId,
      url: copyId,
      actorId: ownBlueskyId,
      actor: {
        ...status.actor!,
        id: ownBlueskyId,
        username: 'maya.bsky.social',
        domain: 'bsky.app',
        name: 'Maya'
      },
      isLocalActor: false,
      network: 'bluesky',
      text: '<p>Trail run at dawn</p>'
    }
    const { container } = renderNotificationItem({
      id: 'notification-bluesky-like',
      actorId: 'https://llun.social/users/llun',
      type: 'like',
      sourceActorId: account.id,
      statusId: copyId,
      account,
      status: copy
    })

    // The mark is held to the verb's last word, so on a narrow row it wraps
    // with that word instead of sitting alone on a line.
    const mark = screen.getByTitle('Bluesky')
    expect(mark.parentElement).toHaveClass('whitespace-nowrap')
    expect(mark.parentElement?.textContent).toBe('post Bluesky')
    // One row shape: "<Name> <verb>".
    expect(mark.parentElement?.parentElement?.textContent).toBe(
      'Ride liked your post Bluesky'
    )
    expect(overlayLink(container)).toHaveAttribute(
      'href',
      expect.stringContaining('/@maya.bsky.social@bsky.app/')
    )
  })

  it('shows a fediverse like with no Bluesky mark', () => {
    renderNotificationItem({
      id: 'notification-fediverse-like',
      actorId: 'https://llun.social/users/llun',
      type: 'like',
      sourceActorId: account.id,
      statusId: status.id,
      account,
      status
    })

    // The whole first line, the name then the verb, with nothing after it.
    expect(screen.getByText(/liked your post/).textContent).toBe(
      'Ride liked your post'
    )
    expect(screen.queryByTitle('Bluesky')).toBeNull()
  })

  it('keeps the reaction in the verb of a Bluesky notification', () => {
    const bluesky = 'https://bsky.app/profile/did:plc:abc'
    renderNotificationItem({
      id: 'notification-bluesky-reaction',
      type: 'emoji_reaction',
      reactionName: ':tada:',
      statusId: `${bluesky}/post/3kxyz`,
      status: {
        ...status,
        id: `${bluesky}/post/3kxyz`,
        actorId: bluesky,
        network: 'bluesky'
      }
    })

    const mark = screen.getByTitle('Bluesky')
    expect(mark.parentElement?.parentElement?.textContent).toBe(
      'Ride reacted with :tada: to your post Bluesky'
    )
    // Held to the last word of the verb on screen, not of the type's default.
    expect(mark.parentElement?.textContent).toBe('post Bluesky')
  })

  it('puts a warn-labeled notification status snippet behind ContentWarning', () => {
    const warnedStatus: StatusNote = {
      ...status,
      text: '<p>Warned notification body</p>',
      blueskyLabels: [{ val: 'misleading', src: 'moderation' }]
    }

    render(
      <PostModerationProvider actorId="https://llun.social/users/llun">
        <NotificationItem
          notification={{
            id: 'notification-warned',
            actorId: 'https://llun.social/users/llun',
            type: 'mention',
            sourceActorId: account.id,
            statusId: warnedStatus.id,
            isRead: true,
            filtered: false,
            createdAt: currentTime,
            updatedAt: currentTime,
            account,
            status: warnedStatus
          }}
          host="llun.social"
          isRead
          currentTime={currentTime}
          observeElement={vi.fn()}
        />
      </PostModerationProvider>
    )

    expect(
      screen.getByText(/Sensitive content — Misleading/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/labeled by Bluesky Moderation/)
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Warned notification body')
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))

    expect(screen.getByText('Warned notification body')).toBeInTheDocument()
  })

  it('does not warn on the viewer’s own status in notifications', () => {
    const ownWarnedStatus: StatusNote = {
      ...status,
      text: '<p>My own post text</p>',
      blueskyLabels: [{ val: 'misleading', src: 'moderation' }]
    }

    render(
      <PostModerationProvider actorId={ownWarnedStatus.actorId}>
        <NotificationItem
          notification={{
            id: 'notification-own-warned',
            actorId: ownWarnedStatus.actorId,
            type: 'like',
            sourceActorId: account.id,
            statusId: ownWarnedStatus.id,
            isRead: true,
            filtered: false,
            createdAt: currentTime,
            updatedAt: currentTime,
            account,
            status: ownWarnedStatus
          }}
          host="llun.social"
          isRead
          currentTime={currentTime}
          observeElement={vi.fn()}
        />
      </PostModerationProvider>
    )

    expect(screen.getByText('My own post text')).toBeInTheDocument()
    expect(
      screen.queryByText(/Sensitive content — Misleading/)
    ).not.toBeInTheDocument()
  })

  it('is a stop for the j and k shortcuts, named for what happened', () => {
    const { container } = renderNotificationItemWithOptions(
      {
        id: 'notification-stop',
        type: 'like',
        statusId: status.id,
        status
      },
      { isRead: false }
    )
    const row = container.querySelector('[data-post-row="notification-stop"]')
    expect(row).toHaveAttribute(
      'data-post-label',
      'Unread: Ride liked your post'
    )
    // What Enter opens.
    expect(row?.querySelector('[data-open-post]')).toHaveAccessibleName(
      'Ride liked your post'
    )
  })

  it('is announced as gone when its account is', async () => {
    renderNotificationItemWithOptions(
      { id: 'notification-gone', type: 'like', account: null },
      { isRead: false }
    )
    const { row } = await stopAndPressEnter()
    expect(row).toHaveTextContent('This notification is no longer available.')
    expect(row).toHaveAccessibleName(
      'Unread: This notification is no longer available.'
    )
  })

  describe('what Enter opens after j', () => {
    const opened = vi.fn()
    // Next's Link leaves a prevented click alone, so nothing navigates.
    const onClick = (event: MouseEvent) => {
      event.preventDefault()
      opened((event.target as Element).closest('a')?.getAttribute('href'))
    }
    beforeEach(() => {
      opened.mockReset()
      window.addEventListener('click', onClick, true)
    })
    afterEach(() => window.removeEventListener('click', onClick, true))

    it.each([
      ['a like', 'like', { statusId: status.id, status }, null],
      ['a follow', 'follow', {}, '/@ride@llun.social'],
      ['a follow request', 'follow_request', {}, '/@ride@llun.social'],
      ['a like of a post that is gone', 'like', {}, '/@ride@llun.social']
    ] as const)('%s', async (_, type, extra, profile) => {
      const { container } = renderNotificationItem({
        id: 'notification-enter',
        type,
        ...extra
      })
      const { row, enterTaken } = await stopAndPressEnter()
      expect(row).toHaveAttribute('data-notification-id', 'notification-enter')
      expect(row).toHaveAccessibleName(/^Ride /)
      expect(enterTaken).toBe(true)
      expect(opened).toHaveBeenCalledExactlyOnceWith(
        profile ?? overlayLink(container)?.getAttribute('href')
      )
    })

    it('leaves Enter to the browser on a notice with nothing to open', async () => {
      renderNotificationItem({
        id: 'notification-none',
        type: 'activity_import'
      })
      const { row, enterTaken } = await stopAndPressEnter()
      expect(row).toHaveAttribute('data-notification-id', 'notification-none')
      expect(enterTaken).toBe(false)
      expect(opened).not.toHaveBeenCalled()
    })
  })

  describe('one row shape', () => {
    it.each([
      ['like', status],
      ['mention', status],
      ['follow', undefined]
    ] as const)(
      'leads a %s row with the person, the glyph on the avatar corner',
      (type, subject) => {
        const { container } = renderNotificationItem({
          id: `notification-shape-${type}`,
          actorId: 'https://llun.social/users/llun',
          type,
          sourceActorId: account.id,
          statusId: subject?.id,
          account,
          status: subject
        })

        const row = container.querySelector('[data-notification-id]')!
        const leading = row.querySelector('.z-10')!.firstElementChild!
        // The avatar (its monogram here) with the type badge on its corner.
        expect(leading).toHaveClass('size-10')
        expect(leading.querySelector('[data-slot="badge"]')).not.toBeNull()
        // Then "<Name> <verb>" on the first line.
        expect(
          within(row as HTMLElement).getAllByRole('link', { name: 'Ride' })
            .length
        ).toBeGreaterThan(0)
      }
    )
  })
})
