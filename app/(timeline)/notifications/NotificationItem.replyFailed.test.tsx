/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { type ComponentProps } from 'react'

import { getNotificationStatusPath } from '@/app/(timeline)/notifications/getNotificationStatusPath'
import type { StatusWithActor } from '@/app/(timeline)/notifications/types'
import { Mastodon } from '@/lib/types/activitypub'
import { StatusNote, StatusType } from '@/lib/types/domain/status'

import { NotificationItem } from './NotificationItem'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() })
}))

const HEADLINE = 'Your reply was not posted to Bluesky'
const currentTime = new Date('2026-12-07T09:00:00.000Z').getTime()
const RECIPIENT_ID = 'https://llun.social/users/llun'

type Notification = ComponentProps<typeof NotificationItem>['notification']

// Self-addressed: the account is the recipient's own.
const account: Mastodon.Account = {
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
}

// The Bluesky post the failed reply answered.
const parent: StatusNote = {
  id: 'https://bsky.app/profile/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/post/3kparent',
  actorId: 'https://bsky.app/profile/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb',
  actor: {
    id: 'https://bsky.app/profile/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb',
    username: 'parent.bsky.social',
    domain: 'bsky.app',
    name: 'Parent',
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
  isLocalActor: false,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://bsky.app/profile/parent.bsky.social/post/3kparent',
  text: '<p>Parent post</p>',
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

const renderItem = (notification: Partial<Notification> = {}) =>
  render(
    <NotificationItem
      notification={{
        id: 'notification-reply-failed',
        type: 'bluesky_reply_failed',
        actorId: RECIPIENT_ID,
        sourceActorId: RECIPIENT_ID,
        statusId: parent.id,
        isRead: true,
        filtered: false,
        createdAt: currentTime,
        updatedAt: currentTime,
        account,
        status: parent,
        ...notification
      }}
      host="llun.social"
      isRead
      currentTime={currentTime}
      observeElement={vi.fn()}
    />
  )

describe('NotificationItem bluesky_reply_failed', () => {
  it('shows the headline, the reason, the text and a Copy text action, and opens the parent post', () => {
    renderItem({
      failedBlueskyReply: {
        text: 'What I meant to say',
        reason: 'Your Bluesky account is no longer linked.',
        kind: 'reply'
      }
    })

    expect(screen.getByText(HEADLINE)).toBeInTheDocument()
    expect(
      screen.getByText('Your Bluesky account is no longer linked.')
    ).toBeInTheDocument()
    expect(screen.getByText('What I meant to say')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Copy text' })
    ).toBeInTheDocument()
    // Self-addressed: the row is named by its headline alone, never by the
    // recipient's own name.
    expect(screen.getByRole('link', { name: HEADLINE })).toHaveAttribute(
      'href',
      getNotificationStatusPath(parent as StatusWithActor)
    )
    expect(screen.queryByText('Llun')).not.toBeInTheDocument()
  })

  it('calls a failed quote a quote', () => {
    renderItem({
      failedBlueskyReply: {
        text: 'Look at this',
        reason: 'Bluesky does not let you quote this post.',
        kind: 'quote'
      }
    })

    expect(
      screen.getByText('Your quote was not posted to Bluesky')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Your quote was not posted to Bluesky' })
    ).toBeInTheDocument()
    expect(screen.queryByText(HEADLINE)).not.toBeInTheDocument()
  })

  it('says the text is gone when the failed reply cannot be read', () => {
    renderItem()

    expect(screen.getByText(HEADLINE)).toBeInTheDocument()
    expect(
      screen.getByText('The text of this reply is no longer available.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('has no row link once the parent post is gone', () => {
    renderItem({
      status: null,
      failedBlueskyReply: {
        text: 'Orphaned reply',
        reason: null,
        kind: 'reply'
      }
    })

    expect(screen.getByText(HEADLINE)).toBeInTheDocument()
    expect(screen.getByText('Orphaned reply')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(
      screen.queryByText('This post is no longer available.')
    ).not.toBeInTheDocument()
  })
})
