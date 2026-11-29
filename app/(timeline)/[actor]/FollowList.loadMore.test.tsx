/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { getBlueskyFollowListPage } from '@/lib/client/accounts'
import type { ActorProfile } from '@/lib/types/domain/actor'

import { FollowList } from './FollowList'

vi.mock('@/lib/client/accounts', () => ({
  getBlueskyFollowListPage: vi.fn()
}))
vi.mock('@/lib/components/follow-action/follow-action', () => ({
  FollowAction: ({ targetActorId }: { targetActorId: string }) => (
    <button type="button">Follow {targetActorId}</button>
  )
}))

const BLUESKY_ID = 'https://bsky.app/profile/did:plc:mayamayamayamayamayamaya'
const profile = (username: string): ActorProfile => ({
  id: `https://bsky.app/profile/did:plc:${username.padEnd(24, 'z')}`,
  username: `${username}.bsky.social`,
  domain: 'bsky.app',
  name: username,
  summary: '',
  iconUrl: '',
  headerImageUrl: '',
  followersUrl: '',
  inboxUrl: '',
  sharedInboxUrl: '',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 0
})

describe('FollowList Load more (a live Bluesky list)', () => {
  beforeEach(() => {
    vi.mocked(getBlueskyFollowListPage).mockReset()
  })

  const renderList = () =>
    render(
      <FollowList
        users={[profile('sam')]}
        isLoggedIn
        loadMore={{
          accountId: BLUESKY_ID,
          direction: 'followers',
          nextMaxId: 'cursor-2'
        }}
      />
    )

  it('appends the next page and stops at the last one', async () => {
    vi.mocked(getBlueskyFollowListPage).mockResolvedValue({
      accounts: [profile('noor')],
      blockedActorIds: [profile('noor').id],
      nextMaxId: null
    })
    renderList()
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(
      await screen.findByText('@noor.bsky.social@bsky.app')
    ).toBeInTheDocument()
    expect(screen.getByText('@sam.bsky.social@bsky.app')).toBeInTheDocument()
    expect(getBlueskyFollowListPage).toHaveBeenCalledWith({
      accountId: BLUESKY_ID,
      direction: 'followers',
      maxId: 'cursor-2'
    })
    // A blocked account on a later page gets no Follow either.
    expect(
      screen.queryByRole('button', { name: `Follow ${profile('noor').id}` })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Load more' })
    ).not.toBeInTheDocument()
  })

  it('keeps Load more under the empty state when a page held no account but more follow', async () => {
    vi.mocked(getBlueskyFollowListPage).mockResolvedValue({
      accounts: [profile('noor')],
      blockedActorIds: [],
      nextMaxId: null
    })
    render(
      <FollowList
        users={[]}
        isLoggedIn
        emptyMessage="No followers yet"
        loadMore={{
          accountId: BLUESKY_ID,
          direction: 'followers',
          nextMaxId: 'cursor-2'
        }}
      />
    )
    // Not "No followers yet": the list goes on past this page.
    expect(screen.getByText('Nothing to show on this page')).toBeInTheDocument()
    expect(screen.queryByText('No followers yet')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(
      await screen.findByText('@noor.bsky.social@bsky.app')
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Nothing to show on this page')
    ).not.toBeInTheDocument()
  })

  it('keeps "No followers yet" for an empty list with nothing after it', () => {
    render(
      <FollowList
        users={[]}
        isLoggedIn
        emptyMessage="No followers yet"
        loadMore={{
          accountId: BLUESKY_ID,
          direction: 'followers',
          nextMaxId: null
        }}
      />
    )
    expect(screen.getByText('No followers yet')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Load more' })
    ).not.toBeInTheDocument()
  })

  it('says a failed page failed above the button, which retries', async () => {
    vi.mocked(getBlueskyFollowListPage)
      .mockRejectedValueOnce(new Error("Bluesky isn't answering right now"))
      .mockResolvedValueOnce({
        accounts: [profile('noor')],
        blockedActorIds: [],
        nextMaxId: 'cursor-3'
      })
    renderList()
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(
      await screen.findByText("Bluesky isn't answering right now")
    ).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(
      await screen.findByText('@noor.bsky.social@bsky.app')
    ).toBeInTheDocument()
    expect(
      screen.queryByText("Bluesky isn't answering right now")
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Load more' })
    ).toBeInTheDocument()
  })
})
