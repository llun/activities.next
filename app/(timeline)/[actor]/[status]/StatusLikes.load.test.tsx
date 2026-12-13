/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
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
      nextMaxId: null
    })

    render(<StatusLikes statusId={statusId} totalLikes={3} />)

    expect(
      await screen.findByText(/The other 2 likes are from other servers/)
    ).toBeInTheDocument()
  })

  it('offers every like when the preview lists fewer but links a next page', async () => {
    // The route dropped likers it could not resolve, yet more remain.
    vi.mocked(getStatusFavouritedBy).mockResolvedValue({
      ok: true,
      accounts: [account('alice'), account('bob')],
      total: 0,
      limit: 6,
      nextMaxId: 'cursor-6'
    })

    render(<StatusLikes statusId={statusId} totalLikes={9} />)

    expect(await screen.findByText('See all likes')).toBeInTheDocument()
    expect(screen.queryByText(REMOTE_NOTE)).not.toBeInTheDocument()
  })

  it('says nothing about remote likes when the list fails to load', async () => {
    vi.mocked(getStatusFavouritedBy).mockResolvedValue({
      ok: false,
      accounts: [],
      total: 0,
      limit: 6,
      nextMaxId: null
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

describe('StatusLikes likes dialog', () => {
  // A fake route that honours the cursor, as the real one does: `max_id` is
  // the index to start from, and the next link is given only when more remain.
  const likers = Array.from({ length: 25 }, (_, index) =>
    account(`user${index}`)
  )
  beforeEach(() => {
    vi.mocked(getStatusFavouritedBy).mockReset()
    vi.mocked(getStatusFavouritedBy).mockImplementation(
      async ({ limit = 40, maxId }) => {
        const start = maxId ? Number(maxId.replace('cursor-', '')) : 0
        const end = start + limit
        return {
          ok: true,
          accounts: likers.slice(start, end),
          total: 0,
          limit,
          nextMaxId: end < likers.length ? `cursor-${end}` : null
        }
      }
    )
  })

  const openDialog = async (totalLikes: number) => {
    render(<StatusLikes statusId={statusId} totalLikes={totalLikes} />)
    fireEvent.click(await screen.findByText('See all likes'))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByText('user0')
    return dialog
  }

  it('pages with the cursor of the next link until there is none', async () => {
    const dialog = await openDialog(25)
    expect(within(dialog).getByText('user19')).toBeInTheDocument()
    expect(within(dialog).queryByText('user20')).not.toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }))

    expect(await within(dialog).findByText('user24')).toBeInTheDocument()
    expect(within(dialog).getByText('user20')).toBeInTheDocument()
    expect(within(dialog).queryByText('user0')).not.toBeInTheDocument()
    expect(getStatusFavouritedBy).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 20, maxId: 'cursor-20' })
    )
    // The last page: no next link, so no Next.
    expect(
      within(dialog).queryByRole('button', { name: 'Next' })
    ).not.toBeInTheDocument()
    expect(within(dialog).getByText('Page 2')).toBeInTheDocument()
    // Every like was listed.
    expect(within(dialog).queryByText(/from other servers/)).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous' }))
    expect(await within(dialog).findByText('user0')).toBeInTheDocument()
  })

  it('says likes are not listed only once the last page shows fewer', async () => {
    const dialog = await openDialog(27)
    expect(within(dialog).queryByText(/from other servers/)).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }))
    await within(dialog).findByText('user24')

    expect(
      within(dialog).getByText(/Likes from other servers are counted/)
    ).toBeInTheDocument()
  })
})
