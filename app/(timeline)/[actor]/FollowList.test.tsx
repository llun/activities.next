/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import type { ActorProfile } from '@/lib/types/domain/actor'

import { FollowList } from './FollowList'

vi.mock('@/lib/components/follow-action/follow-action', () => ({
  FollowAction: ({ targetActorId }: { targetActorId: string }) => (
    <button type="button">Follow {targetActorId}</button>
  )
}))

const actorProfile = (id: string, username: string): ActorProfile => ({
  id,
  username,
  domain: 'example.test',
  name: username,
  summary: '',
  iconUrl: '',
  headerImageUrl: '',
  followersUrl: `${id}/followers`,
  inboxUrl: `${id}/inbox`,
  sharedInboxUrl: 'https://example.test/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 0
})

describe('FollowList', () => {
  it("offers no Follow on the viewer's own row", () => {
    render(
      <FollowList
        users={[
          actorProfile('https://example.test/users/me', 'me'),
          actorProfile('https://example.test/users/other', 'other')
        ]}
        isLoggedIn
        currentActorId="https://example.test/users/me"
      />
    )
    expect(
      screen.queryByRole('button', {
        name: 'Follow https://example.test/users/me'
      })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', {
        name: 'Follow https://example.test/users/other'
      })
    ).toBeInTheDocument()
  })

  it('hides follow actions for blocked relationships', () => {
    render(
      <FollowList
        users={[
          actorProfile('https://example.test/users/visible', 'visible'),
          actorProfile('https://example.test/users/blocked', 'blocked')
        ]}
        isLoggedIn
        blockedActorIds={['https://example.test/users/blocked']}
      />
    )

    expect(
      screen.getByRole('button', {
        name: 'Follow https://example.test/users/visible'
      })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', {
        name: 'Follow https://example.test/users/blocked'
      })
    ).not.toBeInTheDocument()
  })

  it('renders follow actions by default when no blocked actor IDs are provided', () => {
    render(
      <FollowList
        users={[actorProfile('https://example.test/users/visible', 'visible')]}
        isLoggedIn
      />
    )

    expect(
      screen.getByRole('button', {
        name: 'Follow https://example.test/users/visible'
      })
    ).toBeInTheDocument()
  })

  it('renders default empty message when users is empty', () => {
    render(<FollowList users={[]} isLoggedIn />)

    expect(screen.getByText('No accounts yet')).toBeInTheDocument()
  })

  it('renders custom empty message when users is empty and emptyMessage is provided', () => {
    render(
      <FollowList
        users={[]}
        isLoggedIn
        emptyMessage="Not following anyone yet"
      />
    )

    expect(screen.getByText('Not following anyone yet')).toBeInTheDocument()
  })

  it('falls back to username when name is empty', () => {
    const user = actorProfile('https://example.test/users/noname', 'noname')
    user.name = ''
    render(<FollowList users={[user]} isLoggedIn />)

    expect(screen.getByText('noname')).toBeInTheDocument()
  })

  it('renders summary when provided', () => {
    const user = actorProfile('https://example.test/users/bio', 'bio')
    user.summary = 'Hello world biography'
    render(<FollowList users={[user]} isLoggedIn />)

    expect(screen.getByText('Hello world biography')).toBeInTheDocument()
  })

  it('strips html tags and decodes entities from summary', () => {
    const user = actorProfile('https://example.test/users/bio', 'bio')
    user.summary =
      '<p>I write curl. I don&#39;t know anything &amp; <a href="https://example.com">more</a>.</p>'
    render(<FollowList users={[user]} isLoggedIn />)

    expect(
      screen.getByText("I write curl. I don't know anything & more.")
    ).toBeInTheDocument()
  })

  it('does not render summary element when summary consists only of empty html tags', () => {
    const user = actorProfile('https://example.test/users/bio', 'bio')
    user.summary = '<p>   </p>'
    const { container } = render(<FollowList users={[user]} isLoggedIn />)

    expect(container.querySelector('.line-clamp-1')).not.toBeInTheDocument()
  })
})
