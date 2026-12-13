/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, render, screen } from '@testing-library/react'

import { announceLikeChanged } from '@/lib/client/likeEvents'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'

import { StatusLikes } from './StatusLikes'
import { useFavouritedBy } from './useFavouritedBy'

vi.mock('./useFavouritedBy', () => ({
  useFavouritedBy: vi.fn()
}))

const createMockAccount = (
  overrides?: Partial<MastodonAccount>
): MastodonAccount =>
  ({
    id: 'acc-1',
    username: 'alice',
    acct: 'alice@example.com',
    display_name: 'Alice',
    url: 'https://example.com/@alice',
    uri: 'https://example.com/users/alice',
    avatar: '',
    avatar_static: '',
    avatar_description: '',
    header: '',
    header_static: '',
    header_description: '',
    emojis: [],
    fields: [],
    locked: false,
    bot: false,
    group: false,
    discoverable: true,
    created_at: new Date().toISOString(),
    note: '',
    statuses_count: 0,
    followers_count: 0,
    following_count: 0,
    source: {
      privacy: 'public',
      sensitive: false,
      language: '',
      note: '',
      fields: []
    },
    ...overrides
  }) as MastodonAccount

describe('StatusLikes', () => {
  const mockUseFavouritedBy = vi.mocked(useFavouritedBy)

  beforeEach(() => {
    vi.clearAllMocks()
    mockUseFavouritedBy.mockReturnValue({
      accounts: [],
      isLoading: false,
      isLoaded: true,
      isError: false,
      totalCount: 0,
      nextMaxId: null
    })
  })

  it('renders nothing when totalLikes is 0', () => {
    const { container } = render(
      <StatusLikes statusId="test-status-id" totalLikes={0} />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders totalLikes count even when preview accounts are fewer', () => {
    mockUseFavouritedBy.mockReturnValue({
      accounts: [
        createMockAccount({
          id: 'acc-1',
          username: 'alice',
          display_name: 'Alice'
        })
      ],
      isLoading: false,
      isLoaded: true,
      isError: false,
      totalCount: 1,
      nextMaxId: null
    })

    render(<StatusLikes statusId="test-status-id" totalLikes={7} />)

    expect(screen.getByText('7 likes')).toBeInTheDocument()
    expect(screen.getByText('Alice')).toBeInTheDocument()
    // Nothing more can be listed, so no "See all" that opens an empty list;
    // the rest are said to be counted but not listed.
    expect(screen.queryByText('See all likes')).not.toBeInTheDocument()
    expect(
      screen.getByText(/The other 6 likes are from other servers/)
    ).toBeInTheDocument()
  })

  it('offers See all likes only when more can be listed', () => {
    mockUseFavouritedBy.mockReturnValue({
      accounts: Array.from({ length: 6 }, (_, index) =>
        createMockAccount({
          id: `acc-${index}`,
          username: `user${index}`,
          display_name: `User ${index}`
        })
      ),
      isLoading: false,
      isLoaded: true,
      isError: false,
      totalCount: 6,
      nextMaxId: null
    })

    render(<StatusLikes statusId="test-status-id" totalLikes={9} />)

    // Five are shown, the sixth only tells that there are more.
    expect(screen.getByText('User 4')).toBeInTheDocument()
    expect(screen.queryByText('User 5')).not.toBeInTheDocument()
    expect(screen.getByText('See all likes')).toBeInTheDocument()
    expect(screen.queryByText(/from other servers/)).not.toBeInTheDocument()
  })

  it('follows the viewer liking the post without a reload', () => {
    render(<StatusLikes statusId="test-status-id" totalLikes={1} />)
    expect(screen.getByText('1 like')).toBeInTheDocument()

    act(() =>
      announceLikeChanged({ statusId: 'test-status-id', isLiked: true })
    )
    expect(screen.getByText('2 likes')).toBeInTheDocument()
    // The list is asked for again.
    expect(mockUseFavouritedBy).toHaveBeenLastCalledWith(
      expect.objectContaining({ refreshKey: 1 })
    )

    act(() => announceLikeChanged({ statusId: 'other', isLiked: true }))
    expect(screen.getByText('2 likes')).toBeInTheDocument()
  })

  it('uses singular like when totalLikes is 1', () => {
    mockUseFavouritedBy.mockReturnValue({
      accounts: [
        createMockAccount({
          id: 'acc-1',
          username: 'bob',
          display_name: 'Bob'
        })
      ],
      isLoading: false,
      isLoaded: true,
      isError: false,
      totalCount: 1,
      nextMaxId: null
    })

    render(<StatusLikes statusId="test-status-id" totalLikes={1} />)

    expect(screen.getByText('1 like')).toBeInTheDocument()
    expect(screen.queryByText('See all likes')).not.toBeInTheDocument()
  })
})
