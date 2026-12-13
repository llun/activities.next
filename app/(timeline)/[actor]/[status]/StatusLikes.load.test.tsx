/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, waitFor } from '@testing-library/react'
import { renderToString } from 'react-dom/server'

import { getStatusFavouritedBy } from '@/lib/client'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'

import { StatusLikes } from './StatusLikes'

// The real useFavouritedBy, with only the request mocked: the remote-likes
// note must wait for the list to answer.
vi.mock('@/lib/client', () => ({
  getStatusFavouritedBy: vi.fn()
}))

const statusId = 'https://activities.local/users/llun/statuses/post-1'

const account = (username: string) =>
  ({
    id: `https://activities.local/users/${username}`,
    username,
    acct: username,
    display_name: username,
    emojis: []
  }) as unknown as MastodonAccount

const REMOTE_NOTE = /from other servers, so/

describe('StatusLikes remote-likes note', () => {
  beforeEach(() => {
    vi.mocked(getStatusFavouritedBy).mockReset()
  })

  it('says nothing about remote likes in the server HTML', () => {
    vi.mocked(getStatusFavouritedBy).mockReturnValue(new Promise(() => {}))

    const html = renderToString(
      <StatusLikes statusId={statusId} totalLikes={3} />
    )

    expect(html).not.toMatch(REMOTE_NOTE)
    expect(html).toContain('Loading recent likes')
  })

  it('says nothing about remote likes before the list answers', () => {
    vi.mocked(getStatusFavouritedBy).mockReturnValue(new Promise(() => {}))

    render(<StatusLikes statusId={statusId} totalLikes={3} />)

    expect(screen.getByText('3 likes')).toBeInTheDocument()
    expect(screen.queryByText(REMOTE_NOTE)).not.toBeInTheDocument()
  })

  it('says the rest are remote once a shorter list has loaded', async () => {
    vi.mocked(getStatusFavouritedBy).mockResolvedValue({
      ok: true,
      accounts: [account('alice')],
      total: 1,
      limit: 6,
      offset: 0
    })

    render(<StatusLikes statusId={statusId} totalLikes={3} />)

    expect(
      await screen.findByText(/The other 2 likes are from other servers/)
    ).toBeInTheDocument()
  })

  it('says nothing about remote likes when the list fails to load', async () => {
    vi.mocked(getStatusFavouritedBy).mockResolvedValue({
      ok: false,
      accounts: [],
      total: 0,
      limit: 6,
      offset: 0
    })

    render(<StatusLikes statusId={statusId} totalLikes={3} />)

    await waitFor(() =>
      expect(screen.queryByText('Loading recent likes')).not.toBeInTheDocument()
    )
    expect(getStatusFavouritedBy).toHaveBeenCalled()
    expect(screen.getByText('3 likes')).toBeInTheDocument()
    expect(screen.queryByText(REMOTE_NOTE)).not.toBeInTheDocument()
  })
})
