/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import type { NotificationWithAccount } from '@/app/(timeline)/notifications/types'
import { Mastodon } from '@/lib/types/activitypub'
import { StatusNote, StatusType } from '@/lib/types/domain/status'

import { BlueskyEditNotShownNotification } from './BlueskyEditNotShownNotification'

const HOST = 'llun.social'

const account: Mastodon.Account = {
  id: 'https://llun.social/users/llun',
  username: 'llun',
  acct: 'llun@llun.social',
  url: 'https://llun.social/@llun',
  uri: 'https://llun.social/users/llun',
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

const editedStatus: StatusNote = {
  id: 'https://llun.social/users/llun/statuses/1',
  actorId: account.id,
  actor: {
    id: account.id,
    username: 'llun',
    domain: HOST,
    name: 'Llun',
    followersUrl: '',
    inboxUrl: '',
    sharedInboxUrl: '',
    followingCount: 0,
    followersCount: 0,
    statusCount: 1,
    lastStatusAt: null,
    createdAt: 0
  },
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: 0,
  updatedAt: 0,
  type: StatusType.enum.Note,
  url: 'https://llun.social/@llun/1',
  text: '<p>The edited version of my post</p>',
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

const notification: NotificationWithAccount = {
  id: 'notification-edit-not-shown',
  type: 'bluesky_edit_not_shown',
  actorId: account.id,
  sourceActorId: account.id,
  statusId: editedStatus.id,
  isRead: true,
  filtered: false,
  createdAt: 0,
  updatedAt: 0,
  account,
  status: editedStatus
}

const edit = {
  reason: 'Bluesky kept the earlier version of this post.',
  url: 'https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/post/3k'
}

describe('BlueskyEditNotShownNotification', () => {
  it('shows the reason, the post as it reads here and a link to its copy', () => {
    render(
      <BlueskyEditNotShownNotification
        host={HOST}
        notification={notification}
        edit={edit}
      />
    )

    expect(
      screen.getByText('Bluesky kept the earlier version of this post.')
    ).toBeInTheDocument()
    expect(document.querySelector('blockquote')?.textContent).toContain(
      'The edited version of my post'
    )
    expect(
      screen.getByRole('link', { name: 'View on Bluesky' })
    ).toHaveAttribute('href', edit.url)
  })

  it('keeps the post text when the edit cannot be read', () => {
    render(
      <BlueskyEditNotShownNotification
        host={HOST}
        notification={notification}
      />
    )

    expect(
      screen.queryByRole('link', { name: 'View on Bluesky' })
    ).not.toBeInTheDocument()
    expect(document.querySelector('blockquote')?.textContent).toContain(
      'The edited version of my post'
    )
  })

  it('says the post is gone when it is not here any more', () => {
    render(
      <BlueskyEditNotShownNotification
        host={HOST}
        notification={{ ...notification, status: null }}
        edit={edit}
      />
    )

    expect(
      screen.getByText('The text of this post is no longer available.')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'View on Bluesky' })
    ).toBeInTheDocument()
  })
})
