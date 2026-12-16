/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { type ComponentProps } from 'react'

import { getNotificationStatusPath } from '@/app/(timeline)/notifications/getNotificationStatusPath'
import type { StatusWithActor } from '@/app/(timeline)/notifications/types'
import { Mastodon } from '@/lib/types/activitypub'
import { StatusNote } from '@/lib/types/domain/status'

import { NotificationItem } from './NotificationItem'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() })
}))

const HEADLINE = 'Bluesky kept the earlier version of your post'
const currentTime = new Date('2026-12-07T09:00:00.000Z').getTime()
const RECIPIENT_ID = 'https://llun.social/users/llun'

type Notification = ComponentProps<typeof NotificationItem>['notification']

// Self-addressed: the account is the recipient's own.
const account = {
  id: RECIPIENT_ID,
  username: 'llun',
  acct: 'llun@llun.social',
  url: 'https://llun.social/@llun',
  uri: RECIPIENT_ID,
  display_name: 'Llun',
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
  last_status_at: '2026-12-07',
  statuses_count: 1,
  followers_count: 0,
  following_count: 0
} as Mastodon.Account

// The local post that was edited, as it reads here now.
const edited = {
  id: 'https://llun.social/users/llun/statuses/1',
  actorId: RECIPIENT_ID,
  actor: {
    id: RECIPIENT_ID,
    username: 'llun',
    domain: 'llun.social',
    name: 'Llun',
    followersUrl: '',
    inboxUrl: '',
    sharedInboxUrl: '',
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
  type: 'Note',
  url: 'https://llun.social/@llun/1',
  text: '<p>The edited version</p>',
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
} as unknown as StatusNote

const renderItem = (notification: Partial<Notification> = {}) =>
  render(
    <NotificationItem
      notification={{
        id: 'notification-edit-not-shown',
        type: 'bluesky_edit_not_shown',
        actorId: RECIPIENT_ID,
        sourceActorId: RECIPIENT_ID,
        statusId: edited.id,
        isRead: true,
        filtered: false,
        createdAt: currentTime,
        updatedAt: currentTime,
        account,
        status: edited,
        ...notification
      }}
      host="llun.social"
      isRead
      currentTime={currentTime}
      observeElement={vi.fn()}
    />
  )

describe('NotificationItem bluesky_edit_not_shown', () => {
  it('shows the headline, the reason, the post and a link to its copy, and opens the post', () => {
    renderItem({
      blueskyEditNotShown: {
        reason: 'Bluesky kept the earlier version of this post.',
        url: 'https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/post/3k'
      }
    })

    expect(screen.getByText(HEADLINE)).toBeInTheDocument()
    expect(
      screen.getByText('Bluesky kept the earlier version of this post.')
    ).toBeInTheDocument()
    expect(screen.getByText('The edited version')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'View on Bluesky' })
    ).toHaveAttribute(
      'href',
      'https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/post/3k'
    )
    // Self-addressed: the row is named by its headline alone.
    expect(screen.getByRole('link', { name: HEADLINE })).toHaveAttribute(
      'href',
      getNotificationStatusPath(edited as StatusWithActor)
    )
    expect(screen.queryByText('Llun')).not.toBeInTheDocument()
  })

  it('keeps the headline and the post when the edit cannot be read', () => {
    renderItem()

    expect(screen.getByText(HEADLINE)).toBeInTheDocument()
    expect(screen.getByText('The edited version')).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'View on Bluesky' })
    ).not.toBeInTheDocument()
  })

  it('has no row link once the post is gone', () => {
    renderItem({ status: null })

    expect(screen.getByText(HEADLINE)).toBeInTheDocument()
    expect(
      screen.getByText('The text of this post is no longer available.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })
})
