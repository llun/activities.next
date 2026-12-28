/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { useRouter, useSearchParams } from 'next/navigation'

import { type SearchResult, getRelationships, search } from '@/lib/client'
import { createDeferred } from '@/lib/testing/deferred'
import { type StatusNote, StatusType } from '@/lib/types/domain/status'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'

import { SearchPageClient } from './SearchPageClient'

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
  useSearchParams: vi.fn()
}))

vi.mock('@/lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client')>()),
  search: vi.fn(),
  getTrendingTags: vi.fn().mockResolvedValue([]),
  follow: vi.fn().mockResolvedValue(true),
  getFollowStatus: vi.fn().mockResolvedValue('following'),
  getRelationships: vi.fn(
    async ({ targetActorIds }: { targetActorIds: string[] }) =>
      new Map(
        targetActorIds.map((id) => [
          id,
          { id, following: id.endsWith('/bob'), requested: false }
        ])
      )
  )
}))

const mockSearch = search as jest.Mock
const replace = vi.fn()
const push = vi.fn()

const currentActor = {
  id: 'https://local.example/users/searcher',
  username: 'searcher',
  domain: 'local.example',
  followersUrl: 'https://local.example/users/searcher/followers',
  inboxUrl: 'https://local.example/users/searcher/inbox',
  sharedInboxUrl: 'https://local.example/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 1
}

const account = (
  id: string,
  displayName: string,
  acct: string
): MastodonAccount => ({
  id,
  username: acct.split('@')[0],
  acct,
  uri: `https://remote.example/@${acct}`,
  url: `https://remote.example/@${acct}`,
  display_name: displayName,
  note: '<p>Trail runner</p>',
  avatar: '',
  avatar_static: '',
  header: '',
  header_static: '',
  avatar_description: '',
  header_description: '',
  locked: false,
  roles: [],
  indexable: true,
  hide_collections: false,
  noindex: false,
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
  created_at: '2026-05-25T00:00:00.000Z',
  last_status_at: null,
  statuses_count: 12,
  followers_count: 3,
  following_count: 4
})

const hashtag = (name: string) => ({
  name,
  url: `https://local.example/tags/${name}`
})

const emptySearchResult = (): SearchResult => ({
  accounts: [],
  statuses: [],
  hashtags: []
})

const statusActor = {
  ...currentActor,
  name: 'Trail Author'
}

const searchStatus = (id: string, text = id): StatusNote => ({
  id: `https://local.example/users/trail/statuses/${id}`,
  actorId: 'https://local.example/users/trail',
  actor: {
    ...statusActor,
    id: 'https://local.example/users/trail',
    username: 'trail',
    followersUrl: 'https://local.example/users/trail/followers',
    inboxUrl: 'https://local.example/users/trail/inbox'
  },
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: 1_779_664_800_000,
  updatedAt: 1_779_664_800_000,
  type: StatusType.enum.Note,
  url: `https://local.example/@trail/${id}`,
  text: `<p>${text}</p>`,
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
})

const renderSearchPage = (params = '') => {
  ;(useRouter as jest.Mock).mockReturnValue({ replace, push })
  ;(useSearchParams as jest.Mock).mockReturnValue(new URLSearchParams(params))

  return render(
    <SearchPageClient
      host="local.example"
      currentActor={currentActor}
      currentTime={1_779_664_800_000}
    />
  )
}

const selectTab = (name: string) => {
  fireEvent.click(screen.getByRole('radio', { name }))
}

const withoutDOMException = async (callback: () => Promise<void>) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'DOMException')
  Object.defineProperty(globalThis, 'DOMException', {
    configurable: true,
    value: undefined
  })

  try {
    await callback()
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, 'DOMException', descriptor)
    } else {
      Reflect.deleteProperty(globalThis, 'DOMException')
    }
  }
}

const abortError = () =>
  Object.assign(new Error('Search aborted'), { name: 'AbortError' })

describe('SearchPageClient', () => {
  beforeEach(() => {
    mockSearch.mockReset()
    replace.mockReset()
    push.mockReset()
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: vi.fn().mockImplementation(function () {
        return {
          disconnect: vi.fn(),
          observe: vi.fn(),
          unobserve: vi.fn()
        }
      })
    })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(globalThis, 'ResizeObserver')
  })

  it('is a plain /search?q= form until the scripts have loaded', () => {
    renderSearchPage()

    expect(screen.getByRole('search')).toHaveAttribute('action', '/search')
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveAttribute(
      'name',
      'q'
    )
  })

  it('initializes from the URL query and renders grouped all results', async () => {
    mockSearch.mockResolvedValueOnce({
      accounts: [
        account(
          'https://remote.example/users/alice',
          'Alice Runner',
          'alice@remote.example'
        )
      ],
      statuses: [searchStatus('status-1')],
      hashtags: [
        {
          name: 'trailrunning',
          url: 'https://local.example/tags/trailrunning',
          history: [{ day: '0', uses: '7', accounts: '2' }]
        }
      ]
    })

    renderSearchPage('q=trail')

    expect(await screen.findByText('Alice Runner')).toBeInTheDocument()
    expect(screen.getByText('@alice@remote.example')).toBeInTheDocument()
    expect(screen.getByText('status-1')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /#trailrunning/i })
    ).toHaveAttribute('href', '/tags/trailrunning')
    expect(screen.getByText('7 posts')).toBeInTheDocument()
    expect(mockSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        q: 'trail',
        limit: 5,
        resolve: true
      })
    )
  })

  it('offers Follow on profile rows, in the state the viewer is in, but not on their own', async () => {
    mockSearch.mockResolvedValueOnce({
      accounts: [
        account(
          'https://remote.example/users/alice',
          'Alice Runner',
          'alice@remote.example'
        ),
        account(
          'https://remote.example/users/bob',
          'Bob',
          'bob@remote.example'
        ),
        // The viewer's own account, as seen through a second domain this
        // server answers on: matched by actor id (the row's `url`), not by
        // handle; its `id` is the encoded client id, as the API sends it.
        {
          ...account('apurl_c2VhcmNoZXI', 'Me', 'searcher@second.example'),
          url: 'https://local.example/users/searcher'
        },
        account(
          'https://bsky.app/profile/did:plc:lena',
          'Lena',
          'lena.bsky.social@bsky.app'
        )
      ],
      statuses: [],
      hashtags: []
    })

    renderSearchPage('q=run')

    const rows = await screen.findAllByRole('listitem')
    const alice = rows.find((row) => row.textContent?.includes('Alice Runner'))
    const bob = rows.find((row) => row.textContent?.includes('Bob'))
    const me = rows.find((row) => row.textContent?.includes('Me'))
    expect(
      await within(alice!).findByRole('button', { name: 'Follow' })
    ).toBeInTheDocument()
    expect(
      within(bob!).getByRole('button', { name: 'Following' })
    ).toBeInTheDocument()
    expect(within(me!).queryByRole('button')).not.toBeInTheDocument()
    // The Follow button is not inside the row's link.
    expect(
      within(alice!).getByRole('button', { name: 'Follow' }).closest('a')
    ).toBeNull()
    // A Bluesky handle is short, with the Bluesky mark.
    expect(screen.getByText('@lena.bsky.social')).toBeInTheDocument()
  })

  it('offers no Follow on a row the viewer blocks or that blocks the viewer, nor one whose relationship is unknown', async () => {
    vi.mocked(getRelationships).mockResolvedValueOnce(
      new Map([
        [
          'https://remote.example/users/spam',
          { id: 'spam', following: false, blocking: true } as never
        ],
        [
          'https://remote.example/users/troll',
          { id: 'troll', following: false, blocked_by: true } as never
        ]
      ])
    )
    mockSearch.mockResolvedValueOnce({
      accounts: [
        account(
          'https://remote.example/users/spam',
          'Spam',
          'spam@remote.example'
        ),
        account(
          'https://remote.example/users/troll',
          'Troll',
          'troll@remote.example'
        ),
        account(
          'https://remote.example/users/gone',
          'Gone',
          'gone@remote.example'
        )
      ],
      statuses: [],
      hashtags: []
    })

    renderSearchPage('q=s')

    await screen.findByText('Spam')
    await waitFor(() => expect(getRelationships).toHaveBeenCalled())
    // Let the relationships land before asserting nothing rendered.
    await act(async () => {})
    expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull()
  })

  it('keeps a follow from a row when a new search lists the profile again', async () => {
    let params = new URLSearchParams('q=alice&type=accounts')
    ;(useRouter as jest.Mock).mockReturnValue({ replace, push })
    ;(useSearchParams as jest.Mock).mockImplementation(() => params)
    const alice = account(
      'https://remote.example/users/alice',
      'Alice Runner',
      'alice@remote.example'
    )
    mockSearch.mockResolvedValue({
      accounts: [alice],
      statuses: [],
      hashtags: []
    })

    const { rerender } = render(
      <SearchPageClient
        host="local.example"
        currentActor={currentActor}
        currentTime={1_779_664_800_000}
      />
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Follow' }))
    expect(
      await screen.findByRole('button', { name: /Following|Unfollow/ })
    ).toBeInTheDocument()

    params = new URLSearchParams('q=alice runner&type=accounts')
    rerender(
      <SearchPageClient
        host="local.example"
        currentActor={currentActor}
        currentTime={1_779_664_800_000}
      />
    )
    await waitFor(() =>
      expect(mockSearch).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'alice runner' })
      )
    )
    expect(
      await screen.findByRole('button', { name: /Following|Unfollow/ })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Follow' })
    ).not.toBeInTheDocument()
    mockSearch.mockReset()
  })

  it('renders hashtags without history counts', async () => {
    mockSearch.mockResolvedValueOnce({
      ...emptySearchResult(),
      hashtags: [
        {
          name: 'nocount',
          url: 'https://local.example/tags/nocount'
        }
      ]
    })

    renderSearchPage('q=nocount&type=hashtags')

    expect(await screen.findByText('#nocount')).toBeInTheDocument()
    expect(screen.queryByText(/posts$/)).not.toBeInTheDocument()
  })

  it('does not coerce empty hashtag history usage into a post count', async () => {
    mockSearch.mockResolvedValueOnce({
      ...emptySearchResult(),
      hashtags: [
        {
          name: 'emptyuses',
          url: 'https://local.example/tags/emptyuses',
          history: [{ day: '0', uses: '', accounts: '1' }]
        }
      ]
    })

    renderSearchPage('q=emptyuses&type=hashtags')

    expect(await screen.findByText('#emptyuses')).toBeInTheDocument()
    expect(screen.queryByText('0 posts')).not.toBeInTheDocument()
    expect(screen.queryByText(/posts$/)).not.toBeInTheDocument()
  })

  it('renders hashtag counts without Array.prototype.at support', async () => {
    // Only the history loses `at`: jsdom's own CSS engine calls it.
    const history = [{ day: '0', uses: '4', accounts: '1' }]
    Object.defineProperty(history, 'at', { value: undefined })
    mockSearch.mockResolvedValueOnce({
      ...emptySearchResult(),
      hashtags: [
        {
          name: 'legacy',
          url: 'https://local.example/tags/legacy',
          history
        }
      ]
    })

    renderSearchPage('q=legacy&type=hashtags')

    expect(await screen.findByText('#legacy')).toBeInTheDocument()
    expect(screen.getByText('4 posts')).toBeInTheDocument()
  })

  it('renders malformed profile payloads with fallbacks', async () => {
    mockSearch.mockResolvedValueOnce({
      ...emptySearchResult(),
      accounts: [
        {
          ...account('malformed-account', '', ''),
          username: '',
          acct: '',
          note: null
        }
      ]
    })

    renderSearchPage('q=unknown&type=accounts')

    expect(await screen.findByText('Unknown profile')).toBeInTheDocument()
    expect(screen.getByText('@unknown@local.example')).toBeInTheDocument()
    expect(screen.getByText('?')).toBeInTheDocument()
  })

  it('renders a full Unicode character for profile avatar initials', async () => {
    mockSearch.mockResolvedValueOnce({
      ...emptySearchResult(),
      accounts: [account('emoji-account', '😀 Runner', 'emoji@remote.example')]
    })

    renderSearchPage('q=emoji&type=accounts')

    expect(await screen.findByText('😀 Runner')).toBeInTheDocument()
    expect(screen.getByText('😀')).toBeInTheDocument()
  })

  it('renders profile notes with entity decoding and sanitized markup', async () => {
    mockSearch.mockResolvedValueOnce({
      ...emptySearchResult(),
      accounts: [
        {
          ...account('encoded-account', 'Encoded Runner', 'encoded'),
          note: '<p>Tom &amp; Jerry &lt;run&gt; fast</p><script>alert("x")</script>'
        }
      ]
    })

    renderSearchPage('q=encoded&type=accounts')

    expect(
      await screen.findByText('Tom & Jerry <run> fast')
    ).toBeInTheDocument()
    expect(screen.queryByText(/alert/)).not.toBeInTheDocument()
  })

  it('submits searches to URL state and clears blank searches', async () => {
    mockSearch.mockResolvedValueOnce(emptySearchResult())

    renderSearchPage()

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'cycling' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))

    await waitFor(() => {
      expect(push).toHaveBeenCalledWith('/search?q=cycling')
    })
    expect(mockSearch).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'cycling' })
    )

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: '   ' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))

    expect(replace).toHaveBeenCalledWith('/search')
    expect(screen.getByText('No search yet')).toBeInTheDocument()
  })

  it('uses replace when resubmitting the current search query', async () => {
    mockSearch.mockResolvedValue(emptySearchResult())

    renderSearchPage('q=cycling')

    await waitFor(() => {
      expect(mockSearch).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'cycling' })
      )
    })

    fireEvent.click(screen.getByRole('button', { name: 'Search' }))

    expect(replace).toHaveBeenCalledWith('/search?q=cycling')
    expect(push).not.toHaveBeenCalled()
  })

  it('clears visible results and URL state immediately when the input is cleared', async () => {
    mockSearch.mockResolvedValueOnce({
      ...emptySearchResult(),
      accounts: [account('trail-account', 'Trail Runner', 'trail')]
    })

    renderSearchPage('q=trail&type=accounts')

    expect(await screen.findByText('Trail Runner')).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: '' }
    })

    expect(screen.getByText('No search yet')).toBeInTheDocument()
    expect(screen.queryByText('Trail Runner')).not.toBeInTheDocument()
    expect(replace).toHaveBeenCalledWith('/search')
  })

  it('aborts pending searches when the input is cleared', async () => {
    const pendingSearch = createDeferred<ReturnType<typeof emptySearchResult>>()
    mockSearch.mockReturnValueOnce(pendingSearch.promise)

    renderSearchPage('q=trail')

    expect(await screen.findByRole('status')).toHaveTextContent('Searching')
    const signal = mockSearch.mock.calls[0][0].signal as AbortSignal
    expect(signal.aborted).toBe(false)

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: '' }
    })

    expect(signal.aborted).toBe(true)
    expect(screen.getByText('No search yet')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    await act(async () => {
      pendingSearch.resolve(emptySearchResult())
      await pendingSearch.promise
    })
  })

  it('keeps draft input when URL tab state changes without a new query', async () => {
    let params = new URLSearchParams('q=runner&type=accounts')
    ;(useRouter as jest.Mock).mockReturnValue({ replace, push })
    ;(useSearchParams as jest.Mock).mockImplementation(() => params)
    const initialSearch = createDeferred<ReturnType<typeof emptySearchResult>>()
    const tabSearch = createDeferred<ReturnType<typeof emptySearchResult>>()
    mockSearch
      .mockReturnValueOnce(initialSearch.promise)
      .mockReturnValueOnce(tabSearch.promise)

    const { rerender } = render(
      <SearchPageClient
        host="local.example"
        currentActor={currentActor}
        currentTime={1_779_664_800_000}
      />
    )

    await waitFor(() => {
      expect(mockSearch).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'runner', type: 'accounts' })
      )
    })
    await act(async () => {
      initialSearch.resolve(emptySearchResult())
      await initialSearch.promise
    })

    const input = screen.getByRole('searchbox', { name: 'Search' })
    fireEvent.change(input, { target: { value: 'runner draft' } })
    expect(input).toHaveValue('runner draft')

    params = new URLSearchParams('q=runner&type=statuses')
    rerender(
      <SearchPageClient
        host="local.example"
        currentActor={currentActor}
        currentTime={1_779_664_800_000}
      />
    )

    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue(
      'runner draft'
    )

    await waitFor(() => {
      expect(mockSearch).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'runner', type: 'statuses' })
      )
    })
    await act(async () => {
      tabSearch.resolve(emptySearchResult())
      await tabSearch.promise
    })
  })

  it('loads more results from the selected typed tab offset', async () => {
    mockSearch
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        accounts: [account('account-initial', 'Initial Runner', 'initial')]
      })
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        accounts: Array.from({ length: 20 }, (_, index) =>
          account(`account-${index}`, `Runner ${index}`, `runner${index}`)
        )
      })
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        accounts: [account('account-next', 'Next Runner', 'next')]
      })

    renderSearchPage('q=runner')

    expect(await screen.findByText('Initial Runner')).toBeInTheDocument()

    selectTab('Profiles')

    await waitFor(() => {
      expect(mockSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          q: 'runner',
          type: 'accounts',
          limit: 20,
          offset: 0
        })
      )
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))

    await waitFor(() => {
      expect(mockSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          q: 'runner',
          type: 'accounts',
          limit: 20,
          offset: 20
        })
      )
    })
    expect(await screen.findByText('Next Runner')).toBeInTheDocument()
  })

  it.each([
    {
      tab: 'accounts',
      type: 'accounts',
      duplicateText: 'Runner 19',
      appendedText: 'Runner 20',
      initialResults: {
        ...emptySearchResult(),
        accounts: Array.from({ length: 20 }, (_, index) =>
          account(`account-${index}`, `Runner ${index}`, `runner${index}`)
        )
      },
      nextResults: {
        ...emptySearchResult(),
        accounts: [
          account('account-19', 'Runner 19', 'runner19'),
          account('account-20', 'Runner 20', 'runner20')
        ]
      }
    },
    {
      tab: 'statuses',
      type: 'statuses',
      duplicateText: 'status-19',
      appendedText: 'status-20',
      initialResults: {
        ...emptySearchResult(),
        statuses: Array.from({ length: 20 }, (_, index) =>
          searchStatus(`status-${index}`)
        )
      },
      nextResults: {
        ...emptySearchResult(),
        statuses: [searchStatus('status-19'), searchStatus('status-20')]
      }
    },
    {
      tab: 'hashtags',
      type: 'hashtags',
      duplicateText: '#tag19',
      appendedText: '#tag20',
      initialResults: {
        ...emptySearchResult(),
        hashtags: Array.from({ length: 20 }, (_, index) =>
          hashtag(`tag${index}`)
        )
      },
      nextResults: {
        ...emptySearchResult(),
        hashtags: [hashtag('tag19'), hashtag('tag20')]
      }
    }
  ])(
    'deduplicates overlapping $tab load-more results',
    async ({
      type,
      duplicateText,
      appendedText,
      initialResults,
      nextResults
    }) => {
      mockSearch
        .mockResolvedValueOnce(initialResults)
        .mockResolvedValueOnce(nextResults)

      renderSearchPage(`q=runner&type=${type}`)

      fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))

      expect(await screen.findByText(appendedText)).toBeInTheDocument()
      expect(screen.getAllByText(duplicateText)).toHaveLength(1)
    }
  )

  it('resets load-more state when changing tabs during pagination', async () => {
    const loadMoreSearch =
      createDeferred<ReturnType<typeof emptySearchResult>>()
    mockSearch
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        accounts: Array.from({ length: 20 }, (_, index) =>
          account(`account-${index}`, `Runner ${index}`, `runner${index}`)
        )
      })
      .mockReturnValueOnce(loadMoreSearch.promise)
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        statuses: Array.from({ length: 20 }, (_, index) =>
          searchStatus(`status-${index}`)
        )
      })

    renderSearchPage('q=runner&type=accounts')

    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(
      await screen.findByRole('button', { name: 'Loading more' })
    ).toBeDisabled()

    selectTab('Posts')

    await waitFor(() => {
      expect(mockSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          q: 'runner',
          type: 'statuses',
          limit: 20,
          offset: 0
        })
      )
    })
    expect(
      await screen.findByRole('button', { name: 'Load more' })
    ).toBeEnabled()
  })

  it('keeps typed results visible and allows retry when loading more fails', async () => {
    mockSearch
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        accounts: Array.from({ length: 20 }, (_, index) =>
          account(`account-${index}`, `Runner ${index}`, `runner${index}`)
        )
      })
      .mockRejectedValueOnce(new Error('network failed'))
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        accounts: [account('account-next', 'Next Runner', 'next')]
      })

    renderSearchPage('q=runner&type=accounts')

    expect(await screen.findByText('Runner 0')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load more results'
    )
    expect(screen.getByText('Runner 0')).toBeInTheDocument()
    expect(screen.queryByText('Search failed')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Load more' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

    expect(await screen.findByText('Next Runner')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('aborts active pagination requests when unmounted', async () => {
    const loadMoreSearch =
      createDeferred<ReturnType<typeof emptySearchResult>>()
    mockSearch
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        accounts: Array.from({ length: 20 }, (_, index) =>
          account(`account-${index}`, `Runner ${index}`, `runner${index}`)
        )
      })
      .mockReturnValueOnce(loadMoreSearch.promise)

    const { unmount } = renderSearchPage('q=runner&type=accounts')

    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))

    await waitFor(() => {
      expect(mockSearch).toHaveBeenCalledTimes(2)
    })
    const signal = mockSearch.mock.calls[1][0].signal as AbortSignal

    expect(signal.aborted).toBe(false)
    unmount()
    expect(signal.aborted).toBe(true)

    await act(async () => {
      loadMoreSearch.resolve(emptySearchResult())
      await loadMoreSearch.promise
    })
  })

  it('shows an error state when the request fails', async () => {
    mockSearch.mockRejectedValueOnce(new Error('network failed'))

    renderSearchPage('q=trail')

    expect(await screen.findByRole('alert')).toHaveTextContent('Search failed')
  })

  it('searches again when Retry is pressed after a failure', async () => {
    mockSearch
      .mockRejectedValueOnce(new Error('network failed'))
      .mockResolvedValueOnce({
        ...emptySearchResult(),
        accounts: [account('trail-account', 'Trail Runner', 'trail')]
      })

    renderSearchPage('q=trail&type=accounts')

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Trail Runner')).toBeInTheDocument()
    expect(mockSearch).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('ignores aborted searches when DOMException is unavailable', async () => {
    await withoutDOMException(async () => {
      mockSearch.mockRejectedValueOnce(abortError())

      renderSearchPage('q=trail')

      // findByText asserts the loading state appeared; chaining
      // toBeInTheDocument races with React detaching the node once the aborted
      // search settles, so rely on findByText alone here.
      await screen.findByRole('status')
      await waitFor(() => {
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
      })
      expect(screen.queryByText('Search failed')).not.toBeInTheDocument()
    })
  })

  it('announces searching status politely', async () => {
    const pendingSearch = createDeferred<ReturnType<typeof emptySearchResult>>()
    mockSearch.mockReturnValueOnce(pendingSearch.promise)

    renderSearchPage('q=trail')

    // A polite live region names the wait; nothing else announces it.
    expect(await screen.findByRole('status')).toHaveTextContent('Searching')

    await act(async () => {
      pendingSearch.resolve(emptySearchResult())
      await pendingSearch.promise
    })
  })

  it('ignores aborted pagination errors when DOMException is unavailable', async () => {
    await withoutDOMException(async () => {
      mockSearch
        .mockResolvedValueOnce({
          ...emptySearchResult(),
          accounts: Array.from({ length: 20 }, (_, index) =>
            account(`account-${index}`, `Runner ${index}`, `runner${index}`)
          )
        })
        .mockRejectedValueOnce(abortError())

      renderSearchPage('q=runner&type=accounts')

      expect(await screen.findByText('Runner 0')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Load more' })).toBeEnabled()
      })
      expect(
        screen.queryByText('Failed to load more results. Please try again.')
      ).not.toBeInTheDocument()
      expect(screen.getByText('Runner 0')).toBeInTheDocument()
    })
  })

  it('ignores stale responses from earlier searches', async () => {
    const firstSearch = createDeferred<ReturnType<typeof emptySearchResult>>()
    const secondSearch = createDeferred<ReturnType<typeof emptySearchResult>>()
    mockSearch
      .mockReturnValueOnce(firstSearch.promise)
      .mockReturnValueOnce(secondSearch.promise)

    renderSearchPage('q=first')
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(1))

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'second' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))

    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(2))

    await act(async () => {
      secondSearch.resolve({
        ...emptySearchResult(),
        accounts: [account('second-account', 'Second Result', 'second')]
      })
    })
    expect(await screen.findByText('Second Result')).toBeInTheDocument()

    await act(async () => {
      firstSearch.resolve({
        ...emptySearchResult(),
        accounts: [account('first-account', 'First Result', 'first')]
      })
    })

    await waitFor(() => {
      expect(screen.queryByText('First Result')).not.toBeInTheDocument()
    })
  })

  it('says what can be typed and how to find someone on another server', async () => {
    await act(async () => {
      renderSearchPage()
    })

    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveAttribute(
      'placeholder',
      'Name, @address, #tag or word'
    )
    expect(
      screen.getByText(/To find someone on another server/)
    ).toHaveTextContent(
      'To find someone on another server, enter their full address, such as @mira@social.example.'
    )
  })

  it.each([
    ['q=Mira+Lind', true],
    ['q=%40mira', true],
    ['q=Mira&type=accounts', true],
    ['q=Mira&type=hashtags', false],
    ['q=%23gravel', false],
    ['q=from%3Ame', false],
    ['q=%40mira%40social.example', false],
    ['q=https%3A%2F%2Fsocial.example%2F1', false]
  ])(
    'with no results for %s, the hint about a person shows: %s',
    async (params, shown) => {
      mockSearch.mockResolvedValue(emptySearchResult())

      renderSearchPage(params)

      await screen.findByText('No results found')
      expect(screen.queryAllByText(/Looking for a person\?/)).toHaveLength(
        shown ? 1 : 0
      )
    }
  )

  it('shows the operator hint and Search operators disclosure in the empty state', async () => {
    await act(async () => {
      renderSearchPage()
    })

    expect(
      screen.getByRole('heading', { name: 'No search yet' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Narrow posts with operators such as/i)
    ).toBeInTheDocument()

    const summary = screen.getByText('Search operators')
    const disclosure = summary.closest('details')
    expect(disclosure).not.toBeNull()
    expect(
      within(disclosure as HTMLElement).getByText('from:me')
    ).toBeInTheDocument()
    expect(
      within(disclosure as HTMLElement).getByText(
        'Your posts; also from:user@domain'
      )
    ).toBeInTheDocument()
  })

  describe('post sort control', () => {
    it('shows the Sort posts control on All and Posts tabs for word queries and hides it on Profiles and Hashtags', async () => {
      mockSearch.mockResolvedValue({
        ...emptySearchResult(),
        statuses: [searchStatus('sort-1')]
      })

      renderSearchPage('q=trail')

      await screen.findByText('sort-1')
      const sortGroup = screen.getByRole('radiogroup', { name: 'Sort posts' })
      expect(
        within(sortGroup).getByRole('radio', { name: 'Top' })
      ).toHaveAttribute('aria-checked', 'true')
      expect(
        within(sortGroup).getByRole('radio', { name: 'Latest' })
      ).toHaveAttribute('aria-checked', 'false')

      selectTab('Posts')
      expect(
        screen.getByRole('radiogroup', { name: 'Sort posts' })
      ).toBeInTheDocument()
      await screen.findByText('sort-1')

      selectTab('Profiles')
      expect(
        screen.queryByRole('radiogroup', { name: 'Sort posts' })
      ).not.toBeInTheDocument()
      await screen.findByText('No results found')

      selectTab('Hashtags')
      expect(
        screen.queryByRole('radiogroup', { name: 'Sort posts' })
      ).not.toBeInTheDocument()
      await screen.findByText('No results found')
    })

    it('hides the Sort posts control and defaults to latest for operators-only queries', async () => {
      mockSearch.mockResolvedValueOnce(emptySearchResult())

      renderSearchPage('q=from%3Ame+has%3Amedia')

      await waitFor(() => {
        expect(mockSearch).toHaveBeenCalledWith(
          expect.objectContaining({
            q: 'from:me has:media',
            sort: 'latest'
          })
        )
      })
      expect(
        screen.queryByRole('radiogroup', { name: 'Sort posts' })
      ).not.toBeInTheDocument()
    })

    it('defaults to relevance for word queries, switches to latest on click from offset 0, and keeps sort on load more', async () => {
      mockSearch
        .mockResolvedValueOnce({
          ...emptySearchResult(),
          statuses: Array.from({ length: 20 }, (_, index) =>
            searchStatus(`top-${index}`)
          )
        })
        .mockResolvedValueOnce({
          ...emptySearchResult(),
          statuses: Array.from({ length: 20 }, (_, index) =>
            searchStatus(`latest-${index}`)
          )
        })
        .mockResolvedValueOnce({
          ...emptySearchResult(),
          statuses: [searchStatus('latest-20')]
        })

      renderSearchPage('q=trail&type=statuses')

      await waitFor(() => {
        expect(mockSearch).toHaveBeenCalledWith(
          expect.objectContaining({
            q: 'trail',
            type: 'statuses',
            offset: 0,
            sort: 'relevance'
          })
        )
      })
      expect(await screen.findByText('top-0')).toBeInTheDocument()

      const sortGroup = screen.getByRole('radiogroup', { name: 'Sort posts' })
      fireEvent.click(within(sortGroup).getByRole('radio', { name: 'Latest' }))

      expect(replace).toHaveBeenCalledWith(
        '/search?q=trail&type=statuses&sort=latest'
      )
      await waitFor(() => {
        expect(mockSearch).toHaveBeenLastCalledWith(
          expect.objectContaining({
            q: 'trail',
            type: 'statuses',
            offset: 0,
            sort: 'latest'
          })
        )
      })
      expect(await screen.findByText('latest-0')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

      await waitFor(() => {
        expect(mockSearch).toHaveBeenLastCalledWith(
          expect.objectContaining({
            q: 'trail',
            type: 'statuses',
            offset: 20,
            sort: 'latest'
          })
        )
      })
      expect(await screen.findByText('latest-20')).toBeInTheDocument()
    })

    it('honours ?sort=latest from the URL for word queries', async () => {
      mockSearch.mockResolvedValueOnce({
        ...emptySearchResult(),
        statuses: [searchStatus('sort-latest-1')]
      })

      renderSearchPage('q=trail&sort=latest')

      await waitFor(() => {
        expect(mockSearch).toHaveBeenCalledWith(
          expect.objectContaining({
            q: 'trail',
            sort: 'latest'
          })
        )
      })
      const sortGroup = await screen.findByRole('radiogroup', {
        name: 'Sort posts'
      })
      expect(
        within(sortGroup).getByRole('radio', { name: 'Latest' })
      ).toHaveAttribute('aria-checked', 'true')
      expect(
        within(sortGroup).getByRole('radio', { name: 'Top' })
      ).toHaveAttribute('aria-checked', 'false')
    })

    it('keeps the Sort posts control focused after switching on All', async () => {
      mockSearch.mockResolvedValue({
        ...emptySearchResult(),
        statuses: [searchStatus('sort-focus-1')]
      })

      renderSearchPage('q=trail')

      await screen.findByText('sort-focus-1')
      const latest = within(
        screen.getByRole('radiogroup', { name: 'Sort posts' })
      ).getByRole('radio', { name: 'Latest' })
      latest.focus()
      fireEvent.click(latest)

      await waitFor(() => {
        expect(mockSearch).toHaveBeenCalledWith(
          expect.objectContaining({ sort: 'latest' })
        )
      })
      // Through the reload: the results are gone, then back.
      await screen.findByText('sort-focus-1')
      expect(document.activeElement).toBe(
        within(
          screen.getByRole('radiogroup', { name: 'Sort posts' })
        ).getByRole('radio', { name: 'Latest' })
      )
    })

    it('treats an unknown operator as words', async () => {
      mockSearch.mockResolvedValue(emptySearchResult())

      renderSearchPage('q=foo%3Abar&type=statuses')

      await waitFor(() => {
        expect(mockSearch).toHaveBeenCalledWith(
          expect.objectContaining({ q: 'foo:bar', sort: 'relevance' })
        )
      })
      expect(
        screen.getByRole('radiogroup', { name: 'Sort posts' })
      ).toBeInTheDocument()
    })

    it('treats an excluded phrase and known operators as no words', async () => {
      mockSearch.mockResolvedValue({
        ...emptySearchResult(),
        statuses: [searchStatus('sort-excluded-1')]
      })

      renderSearchPage('q=from%3Ame+-%22hello+world%22&type=statuses')

      await waitFor(() => {
        expect(mockSearch).toHaveBeenCalledWith(
          expect.objectContaining({ sort: 'latest' })
        )
      })
      expect(
        screen.queryByRole('radiogroup', { name: 'Sort posts' })
      ).not.toBeInTheDocument()
    })

    it('sends Latest for a query without words even when Top was picked', async () => {
      mockSearch.mockResolvedValue(emptySearchResult())

      renderSearchPage('q=from%3Ame&sort=relevance&type=statuses')

      await waitFor(() => {
        expect(mockSearch).toHaveBeenCalledWith(
          expect.objectContaining({ q: 'from:me', sort: 'latest' })
        )
      })
      expect(mockSearch).not.toHaveBeenCalledWith(
        expect.objectContaining({ sort: 'relevance' })
      )
    })

    it('forgets the picked order when the query is cleared', async () => {
      mockSearch.mockResolvedValue(emptySearchResult())

      renderSearchPage('q=trail&sort=latest')
      await waitFor(() => {
        expect(mockSearch).toHaveBeenCalledWith(
          expect.objectContaining({ q: 'trail', sort: 'latest' })
        )
      })

      const searchbox = screen.getByRole('searchbox', { name: 'Search' })
      fireEvent.change(searchbox, { target: { value: '' } })
      fireEvent.change(searchbox, { target: { value: 'cycling' } })
      fireEvent.click(screen.getByRole('button', { name: 'Search' }))

      await waitFor(() => {
        expect(push).toHaveBeenCalledWith('/search?q=cycling')
      })
      await waitFor(() => {
        expect(mockSearch).toHaveBeenLastCalledWith(
          expect.objectContaining({ q: 'cycling', sort: 'relevance' })
        )
      })
    })
  })
})
