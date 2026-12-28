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
  waitFor
} from '@testing-library/react'

import { getFavourites, likeStatus, undoLikeStatus } from '@/lib/client'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import { createDeferred } from '@/lib/testing/deferred'
import {
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import {
  StatusAnnounce,
  StatusNote,
  StatusType
} from '@/lib/types/domain/status'

import { FavoritesTimeline } from './FavoritesTimeline'

vi.mock('@/lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client')>()),
  bookmarkStatus: vi.fn(),
  getFavourites: vi.fn(),
  likeStatus: vi.fn(),
  repostStatus: vi.fn(),
  undoBookmarkStatus: vi.fn(),
  undoLikeStatus: vi.fn(),
  undoRepostStatus: vi.fn(),
  getTranslationCapability: vi.fn().mockResolvedValue({
    enabled: false,
    defaultLanguage: null
  }),
  getTranslationLanguages: vi.fn().mockResolvedValue({})
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn()
  })
}))

const currentTime = new Date('2026-04-26T10:00:00.000Z').getTime()

const actor = {
  id: 'https://activities.local/users/llun',
  username: 'llun',
  domain: 'activities.local',
  name: 'Llun',
  followersUrl: 'https://activities.local/users/llun/followers',
  inboxUrl: 'https://activities.local/users/llun/inbox',
  sharedInboxUrl: 'https://activities.local/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: currentTime
}

const favouritedStatus: StatusNote = {
  id: 'https://remote.example/users/author/statuses/favourited',
  actorId: 'https://remote.example/users/author',
  actor: {
    ...actor,
    id: 'https://remote.example/users/author',
    username: 'author',
    domain: 'remote.example',
    name: 'Author',
    followersUrl: 'https://remote.example/users/author/followers',
    inboxUrl: 'https://remote.example/users/author/inbox',
    sharedInboxUrl: 'https://remote.example/inbox'
  },
  to: [],
  cc: [],
  edits: [],
  isLocalActor: false,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://remote.example/@author/favourited',
  text: 'Favourited post',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: true,
  isActorBookmarked: false,
  totalLikes: 1,
  totalShares: 0,
  attachments: [],
  tags: []
}

const boostActor = {
  ...actor,
  id: 'https://activities.local/users/booster',
  username: 'booster',
  name: 'Booster'
}

const boostedFavouritedStatus: StatusAnnounce = {
  id: 'https://activities.local/users/booster/statuses/boost-1',
  actorId: boostActor.id,
  actor: boostActor,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Announce,
  originalStatus: favouritedStatus
}

const nestedBoostedFavouritedStatus: StatusAnnounce = {
  ...boostedFavouritedStatus,
  id: 'https://activities.local/users/booster/statuses/boost-2',
  originalStatus: boostedFavouritedStatus
}

describe('FavoritesTimeline', () => {
  let intersectionObserverCallback:
    ((entries: IntersectionObserverEntry[]) => void) | null = null
  let intersectionObserverDisconnect: jest.Mock
  let intersectionObserverObserve: jest.Mock

  beforeEach(() => {
    vi.clearAllMocks()
    intersectionObserverCallback = null
    intersectionObserverDisconnect = vi.fn()
    intersectionObserverObserve = vi.fn()
    ;(undoLikeStatus as jest.Mock).mockResolvedValue(true)
    ;(getFavourites as jest.Mock).mockResolvedValue({
      statuses: [],
      nextMaxFavouriteId: null,
      prevMinFavouriteId: null
    })
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      value: vi.fn().mockImplementation(function (callback) {
        intersectionObserverCallback = callback
        return {
          disconnect: intersectionObserverDisconnect,
          observe: intersectionObserverObserve
        }
      })
    })
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: vi.fn().mockImplementation(function () {
        return {
          disconnect: vi.fn(),
          observe: vi.fn()
        }
      })
    })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(globalThis, 'IntersectionObserver')
    Reflect.deleteProperty(globalThis, 'ResizeObserver')
  })

  it('removes a post from the list after unfavouriting it', async () => {
    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[favouritedStatus]}
        initialNextMaxFavouriteId={null}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Unlike/ }))

    await waitFor(() => {
      expect(screen.queryByText('Favourited post')).not.toBeInTheDocument()
    })
    expect(undoLikeStatus).toHaveBeenCalledWith({
      statusId: favouritedStatus.id
    })
    expect(
      screen.getAllByText('Removed from liked posts.').length
    ).toBeGreaterThan(0)
  })

  it('likes an unliked post again from its Undo row', async () => {
    ;(likeStatus as jest.Mock).mockResolvedValue(true)
    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[favouritedStatus]}
        initialNextMaxFavouriteId={null}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Unlike/ }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    expect(screen.getByText('Removed from liked posts.')).toBeInTheDocument()
    fireEvent.click(undo)

    await waitFor(() =>
      expect(likeStatus).toHaveBeenCalledWith({ statusId: favouritedStatus.id })
    )
    expect(await screen.findByText('Favourited post')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Unlike/ })).toBeInTheDocument()
  })

  it('still lists a post liked again from its Undo row on Back', async () => {
    ;(likeStatus as jest.Mock).mockResolvedValue(true)
    window.scrollTo = vi.fn()
    forgetListPlaces()
    const navigation = installFakeNavigation('/liked')
    try {
      const page = (
        <FavoritesTimeline
          host="activities.local"
          currentActor={actor}
          currentTime={currentTime}
          statuses={[favouritedStatus]}
          initialNextMaxFavouriteId={null}
        />
      )
      const { unmount } = render(page)
      fireEvent.click(screen.getByRole('button', { name: /Unlike/ }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
      expect(await screen.findByText('Favourited post')).toBeInTheDocument()

      act(() => {
        navigation.push('/post')
        unmount()
      })
      act(() => navigation.go(-1))
      render(page)
      expect(screen.getByText('Favourited post')).toBeInTheDocument()
    } finally {
      uninstallFakeNavigation()
    }
  })

  it('lists a post on Back whose Undo was answered after the page was left', async () => {
    const pending = createDeferred<boolean>()
    ;(likeStatus as jest.Mock).mockReturnValue(pending.promise)
    window.scrollTo = vi.fn()
    forgetListPlaces()
    const navigation = installFakeNavigation('/liked')
    try {
      const page = (
        <FavoritesTimeline
          host="activities.local"
          currentActor={actor}
          currentTime={currentTime}
          statuses={[favouritedStatus]}
          initialNextMaxFavouriteId={null}
        />
      )
      const { unmount } = render(page)
      fireEvent.click(screen.getByRole('button', { name: /Unlike/ }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

      act(() => {
        navigation.push('/post')
        unmount()
      })
      await act(async () => pending.resolve(true))
      act(() => navigation.go(-1))
      render(page)
      expect(screen.getByText('Favourited post')).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Unlike, 1 like' })
      ).toBeInTheDocument()
    } finally {
      uninstallFakeNavigation()
    }
  })

  it('does not list a post on Back that was left unliked', async () => {
    window.scrollTo = vi.fn()
    forgetListPlaces()
    const navigation = installFakeNavigation('/liked')
    try {
      const page = (
        <FavoritesTimeline
          host="activities.local"
          currentActor={actor}
          currentTime={currentTime}
          statuses={[
            favouritedStatus,
            {
              ...favouritedStatus,
              id: 'https://remote.example/users/author/statuses/another',
              text: 'Another post'
            }
          ]}
          initialNextMaxFavouriteId={null}
        />
      )
      const { unmount } = render(page)
      fireEvent.click(screen.getAllByRole('button', { name: /Unlike/ })[0])
      await screen.findByRole('button', { name: 'Undo' })

      act(() => {
        navigation.push('/post')
        unmount()
      })
      act(() => navigation.go(-1))
      render(page)
      expect(screen.getByText('Another post')).toBeInTheDocument()
      expect(screen.queryByText('Favourited post')).not.toBeInTheDocument()
    } finally {
      uninstallFakeNavigation()
    }
  })

  it('keeps a post that was liked again before its unlike was answered', async () => {
    const unlike = createDeferred<boolean>()
    const like = createDeferred<boolean>()
    ;(undoLikeStatus as jest.Mock).mockReturnValueOnce(unlike.promise)
    ;(likeStatus as jest.Mock).mockReturnValueOnce(like.promise)
    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[favouritedStatus]}
        initialNextMaxFavouriteId={null}
      />
    )

    const heart = screen.getByRole('button', { name: 'Unlike, 1 like' })
    fireEvent.click(heart)
    fireEvent.click(heart)
    await act(async () => unlike.resolve(true))
    await waitFor(() => expect(likeStatus).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('Removed from liked posts.')).toBeNull()
    await act(async () => like.resolve(true))

    expect(heart).toBeInTheDocument()
    expect(heart).toHaveAccessibleName('Unlike, 1 like')
    expect(screen.queryByText('Removed from liked posts.')).toBeNull()
  })

  it('keeps the Undo row and says so when liking again fails', async () => {
    ;(likeStatus as jest.Mock).mockResolvedValue(false)
    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[favouritedStatus]}
        initialNextMaxFavouriteId={null}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Unlike/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t like it again. Try again.'
    )
    expect(screen.queryByText('Favourited post')).toBeNull()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
  })

  it('continues loading when a favourite page has no readable statuses', async () => {
    ;(getFavourites as jest.Mock)
      .mockResolvedValueOnce({
        statuses: [],
        nextMaxFavouriteId: 'favourite-2',
        prevMinFavouriteId: null
      })
      .mockResolvedValueOnce({
        statuses: [favouritedStatus],
        nextMaxFavouriteId: null,
        prevMinFavouriteId: 'favourite-2'
      })

    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[]}
        initialNextMaxFavouriteId="favourite-1"
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

    await screen.findByText('Favourited post')
    expect(getFavourites).toHaveBeenNthCalledWith(1, {
      maxFavouriteId: 'favourite-1'
    })
    expect(getFavourites).toHaveBeenNthCalledWith(2, {
      maxFavouriteId: 'favourite-2'
    })
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('disconnects the observer when the load-more sentinel is removed', async () => {
    ;(getFavourites as jest.Mock).mockResolvedValueOnce({
      statuses: [favouritedStatus],
      nextMaxFavouriteId: null,
      prevMinFavouriteId: null
    })

    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[]}
        initialNextMaxFavouriteId="favourite-1"
      />
    )

    await waitFor(() => {
      expect(intersectionObserverObserve).toHaveBeenCalled()
    })

    await act(async () => {
      intersectionObserverCallback?.([
        { isIntersecting: true } as IntersectionObserverEntry
      ])
    })

    await screen.findByText('Favourited post')
    await waitFor(() => {
      expect(intersectionObserverDisconnect).toHaveBeenCalled()
    })
  })

  it('removes a boosted post when unliking it', async () => {
    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[boostedFavouritedStatus]}
        initialNextMaxFavouriteId={null}
      />
    )

    expect(screen.getByText('Favourited post')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Unlike/ }))

    await waitFor(() => {
      expect(screen.queryByText('Favourited post')).not.toBeInTheDocument()
    })
    expect(undoLikeStatus).toHaveBeenCalledWith({
      statusId: favouritedStatus.id
    })
    expect(
      screen.getAllByText('Removed from liked posts.').length
    ).toBeGreaterThan(0)
  })

  it('removes a nested boosted post when unliking its root original', async () => {
    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[nestedBoostedFavouritedStatus]}
        initialNextMaxFavouriteId={null}
      />
    )

    expect(screen.getByText('Favourited post')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Unlike/ }))

    await waitFor(() => {
      expect(screen.queryByText('Favourited post')).not.toBeInTheDocument()
    })
    expect(undoLikeStatus).toHaveBeenCalledWith({
      statusId: favouritedStatus.id
    })
    expect(
      screen.getAllByText('Removed from liked posts.').length
    ).toBeGreaterThan(0)
  })

  it('removes both direct and boosted representations when post is unfavourited', async () => {
    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[favouritedStatus, boostedFavouritedStatus]}
        initialNextMaxFavouriteId={null}
      />
    )

    const unlikeButtons = screen.getAllByRole('button', { name: /Unlike/ })
    expect(unlikeButtons).toHaveLength(2)

    fireEvent.click(unlikeButtons[0])

    await waitFor(() => {
      expect(screen.queryByText('Favourited post')).not.toBeInTheDocument()
    })
    expect(
      screen.getAllByText('Removed from liked posts.').length
    ).toBeGreaterThan(0)
  })

  it('preserves server-provided cursor for next-page loading after a post is removed', async () => {
    ;(getFavourites as jest.Mock).mockResolvedValueOnce({
      statuses: [
        { ...favouritedStatus, id: 'next-fav-1', text: 'Second page post' }
      ],
      nextMaxFavouriteId: null,
      prevMinFavouriteId: 'cursor-1'
    })

    render(
      <FavoritesTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[favouritedStatus]}
        initialNextMaxFavouriteId="cursor-1"
      />
    )

    // Remove the post by unliking
    fireEvent.click(screen.getByRole('button', { name: /Unlike/ }))
    await waitFor(() => {
      expect(screen.queryByText('Favourited post')).not.toBeInTheDocument()
    })

    // Click load more - must use cursor-1, not reconstructed status ID
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

    await screen.findByText('Second page post')
    expect(getFavourites).toHaveBeenCalledWith({
      maxFavouriteId: 'cursor-1'
    })
  })
})
