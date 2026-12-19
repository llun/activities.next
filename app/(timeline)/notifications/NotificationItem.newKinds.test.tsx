/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { type ComponentProps } from 'react'

import { Mastodon } from '@/lib/types/activitypub'
import { StatusNote, StatusPoll, StatusType } from '@/lib/types/domain/status'

import { NotificationItem } from './NotificationItem'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() })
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

const poll: StatusPoll = {
  ...status,
  id: 'https://llun.social/users/ride/statuses/poll-1',
  url: 'https://llun.social/@ride/poll-1',
  type: StatusType.enum.Poll,
  text: 'Best winter riding snack?',
  endAt: currentTime - 1000,
  pollType: 'oneOf',
  votersCount: 31,
  choices: [
    {
      statusId: 'https://llun.social/users/ride/statuses/poll-1',
      title: 'Flapjack',
      totalVotes: 18,
      createdAt: currentTime,
      updatedAt: currentTime
    },
    {
      statusId: 'https://llun.social/users/ride/statuses/poll-1',
      title: 'Banana',
      totalVotes: 13,
      createdAt: currentTime,
      updatedAt: currentTime
    }
  ]
} as StatusPoll

describe('NotificationItem new kinds', () => {
  it('shows a post alert as "<Name> posted" with the post in full contrast', () => {
    const { container } = renderNotificationItem({
      id: 'notification-status',
      type: 'status',
      statusId: status.id,
      status
    })
    expect(screen.getByText('posted')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ride' })).toBeInTheDocument()
    expect(screen.getByText(/Morning Ride/).closest('div')).toHaveClass(
      'text-foreground'
    )
    expect(overlayLink(container)).toHaveAttribute('aria-label', 'Ride posted')
  })

  it('shows an edit of a reposted post', () => {
    renderNotificationItem({
      id: 'notification-update',
      type: 'update',
      statusId: status.id,
      status
    })
    expect(screen.getByText('edited a post you reposted')).toBeInTheDocument()
    expect(screen.getByText(/Morning Ride/)).toBeInTheDocument()
  })

  it('shows an ended poll a viewer voted in, with how it came out', () => {
    const { container } = renderNotificationItem({
      id: 'notification-poll',
      type: 'poll',
      statusId: poll.id,
      status: poll
    })
    expect(
      screen.getByText('A poll you voted in has ended')
    ).toBeInTheDocument()
    expect(screen.getByText(/Best winter riding snack/)).toBeInTheDocument()
    expect(
      screen.getByText('Flapjack won with 58% of 31 votes.')
    ).toBeInTheDocument()
    // The author's avatar leads the row, the poll glyph on its corner.
    expect(container.querySelector('[data-slot="avatar"]')).not.toBeNull()
    expect(overlayLink(container)).toHaveAttribute(
      'aria-label',
      'A poll you voted in has ended'
    )
  })

  it('says "Your poll has ended" to the poll author', () => {
    renderNotificationItem({
      id: 'notification-own-poll',
      type: 'poll',
      actorId: account.id,
      sourceActorId: account.id,
      statusId: poll.id,
      status: poll
    })
    expect(screen.getByText('Your poll has ended')).toBeInTheDocument()
  })

  it('shows a report to an admin with the target, the summary and the report link', () => {
    const { container } = renderNotificationItem({
      id: 'notification-report',
      type: 'admin_report',
      groupKey: 'report:report-1',
      adminReport: {
        href: '/admin/reports/report-1',
        targetHandle: '@quickdeals@junk.example',
        summary: 'Spam · 2 posts attached · forwarded from junk.example'
      }
    })
    expect(screen.getByRole('link', { name: 'Ride' })).toBeInTheDocument()
    expect(screen.getByText('@quickdeals@junk.example')).toBeInTheDocument()
    expect(screen.getByText('Admin')).toBeInTheDocument()
    expect(
      screen.getByText('Spam · 2 posts attached · forwarded from junk.example')
    ).toBeInTheDocument()
    const overlay = overlayLink(container)
    expect(overlay).toHaveAttribute('href', '/admin/reports/report-1')
    expect(overlay).toHaveAttribute(
      'aria-label',
      'Ride reported @quickdeals@junk.example'
    )
  })

  it('keeps a report row without details when the viewer is no longer an admin', () => {
    const { container } = renderNotificationItem({
      id: 'notification-report-gone',
      type: 'admin_report',
      groupKey: 'report:report-1'
    })
    expect(
      screen.getByText('This report is no longer available.')
    ).toBeInTheDocument()
    expect(overlayLink(container)).toBeNull()
  })
})
