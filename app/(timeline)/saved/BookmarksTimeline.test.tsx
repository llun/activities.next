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

import { bookmarkStatus, getBookmarks, undoBookmarkStatus } from '@/lib/client'
import { fileStatusInBookmarkFolder } from '@/lib/client/bookmarkFolders'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import { setBookmarkFolders } from '@/lib/components/bookmarks/bookmarkFolderStore'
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

import { BookmarksTimeline } from './BookmarksTimeline'

vi.mock('@/lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client')>()),
  bookmarkStatus: vi.fn(),
  getBookmarks: vi.fn(),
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

vi.mock('@/lib/client/bookmarkFolders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client/bookmarkFolders')>()),
  setStatusBookmarkFolder: vi.fn(),
  fileStatusInBookmarkFolder: vi.fn()
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn()
  }),
  useSearchParams: () => null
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

const bookmarkedStatus: StatusNote = {
  id: 'https://remote.example/users/author/statuses/bookmarked',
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
  url: 'https://remote.example/@author/bookmarked',
  text: 'Bookmarked post',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: true,
  totalLikes: 0,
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

const boostedBookmarkedStatus: StatusAnnounce = {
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
  originalStatus: bookmarkedStatus
}

const nestedBoostedBookmarkedStatus: StatusAnnounce = {
  ...boostedBookmarkedStatus,
  id: 'https://activities.local/users/booster/statuses/boost-2',
  originalStatus: boostedBookmarkedStatus
}

describe('BookmarksTimeline', () => {
  let intersectionObserverCallback:
    ((entries: IntersectionObserverEntry[]) => void) | null = null
  let intersectionObserverDisconnect: jest.Mock
  let intersectionObserverObserve: jest.Mock

  beforeEach(() => {
    vi.clearAllMocks()
    intersectionObserverCallback = null
    intersectionObserverDisconnect = vi.fn()
    intersectionObserverObserve = vi.fn()
    ;(undoBookmarkStatus as jest.Mock).mockResolvedValue(true)
    ;(getBookmarks as jest.Mock).mockResolvedValue({
      statuses: [],
      nextMaxBookmarkId: null,
      prevMinBookmarkId: null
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
    window.history.replaceState(null, '', '/')
    Reflect.deleteProperty(globalThis, 'IntersectionObserver')
    Reflect.deleteProperty(globalThis, 'ResizeObserver')
  })

  it('removes a post from the list after unbookmarking it', async () => {
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[bookmarkedStatus]}
        initialNextMaxBookmarkId={null}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))

    await waitFor(() => {
      expect(screen.queryByText('Bookmarked post')).not.toBeInTheDocument()
    })
    expect(undoBookmarkStatus).toHaveBeenCalledWith({
      statusId: bookmarkedStatus.id
    })
    expect(
      screen.getAllByText('Removed from saved posts.').length
    ).toBeGreaterThan(0)
  })

  it('saves an unsaved post again from its Undo row', async () => {
    ;(bookmarkStatus as jest.Mock).mockResolvedValue(true)
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[bookmarkedStatus]}
        initialNextMaxBookmarkId={null}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    expect(screen.getByText('Removed from saved posts.')).toBeInTheDocument()
    fireEvent.click(undo)

    await waitFor(() =>
      expect(bookmarkStatus).toHaveBeenCalledWith({
        statusId: bookmarkedStatus.id
      })
    )
    expect(await screen.findByText('Bookmarked post')).toBeInTheDocument()
    expect(screen.queryByText('Removed from saved posts.')).toBeNull()
  })

  it('still lists a post saved again from its Undo row on Back', async () => {
    ;(bookmarkStatus as jest.Mock).mockResolvedValue(true)
    window.scrollTo = vi.fn()
    forgetListPlaces()
    const navigation = installFakeNavigation('/saved')
    try {
      const page = (
        <BookmarksTimeline
          host="activities.local"
          currentActor={actor}
          currentTime={currentTime}
          statuses={[bookmarkedStatus]}
          initialNextMaxBookmarkId={null}
        />
      )
      const { unmount } = render(page)
      fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
      expect(await screen.findByText('Bookmarked post')).toBeInTheDocument()

      act(() => {
        navigation.push('/post')
        unmount()
      })
      act(() => navigation.go(-1))
      render(page)
      expect(screen.getByText('Bookmarked post')).toBeInTheDocument()
    } finally {
      uninstallFakeNavigation()
    }
  })

  it('lists a post on Back whose Undo was answered after the page was left', async () => {
    const pending = createDeferred<boolean>()
    ;(bookmarkStatus as jest.Mock).mockReturnValue(pending.promise)
    window.scrollTo = vi.fn()
    forgetListPlaces()
    const navigation = installFakeNavigation('/saved')
    try {
      const page = (
        <BookmarksTimeline
          host="activities.local"
          currentActor={actor}
          currentTime={currentTime}
          statuses={[bookmarkedStatus]}
          initialNextMaxBookmarkId={null}
        />
      )
      const { unmount } = render(page)
      fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

      act(() => {
        navigation.push('/post')
        unmount()
      })
      await act(async () => pending.resolve(true))
      act(() => navigation.go(-1))
      render(page)
      expect(screen.getByText('Bookmarked post')).toBeInTheDocument()
    } finally {
      uninstallFakeNavigation()
    }
  })

  it('does not list a post on Back that was left unsaved', async () => {
    window.scrollTo = vi.fn()
    forgetListPlaces()
    const navigation = installFakeNavigation('/saved')
    try {
      const page = (
        <BookmarksTimeline
          host="activities.local"
          currentActor={actor}
          currentTime={currentTime}
          statuses={[
            bookmarkedStatus,
            {
              ...bookmarkedStatus,
              id: 'https://remote.example/users/author/statuses/another',
              text: 'Another post'
            }
          ]}
          initialNextMaxBookmarkId={null}
        />
      )
      const { unmount } = render(page)
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Remove from saved' })[0]
      )
      await screen.findByRole('button', { name: 'Undo' })

      act(() => {
        navigation.push('/post')
        unmount()
      })
      act(() => navigation.go(-1))
      render(page)
      expect(screen.getByText('Another post')).toBeInTheDocument()
      expect(screen.queryByText('Bookmarked post')).not.toBeInTheDocument()
    } finally {
      uninstallFakeNavigation()
    }
  })

  it('files an unsaved post back into its folder on Undo', async () => {
    ;(fileStatusInBookmarkFolder as jest.Mock).mockResolvedValue(200)
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[{ ...bookmarkedStatus, bookmarkFolderId: 'folder-1' }]}
        initialNextMaxBookmarkId={null}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    await waitFor(() =>
      expect(fileStatusInBookmarkFolder).toHaveBeenCalledWith({
        statusId: bookmarkedStatus.id,
        folderId: 'folder-1'
      })
    )
    expect(bookmarkStatus).not.toHaveBeenCalled()
  })

  it('still saves the post on Undo when its folder is gone', async () => {
    ;(fileStatusInBookmarkFolder as jest.Mock).mockResolvedValue(404)
    ;(bookmarkStatus as jest.Mock).mockResolvedValue(true)
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[{ ...bookmarkedStatus, bookmarkFolderId: 'folder-1' }]}
        initialNextMaxBookmarkId={null}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    await waitFor(() =>
      expect(bookmarkStatus).toHaveBeenCalledWith({
        statusId: bookmarkedStatus.id
      })
    )
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    )
    // All saved posts still lists it, now unfiled.
    expect(
      document.querySelector(`[data-status-id="${bookmarkedStatus.id}"]`)
    ).not.toBeNull()
  })

  it("drops a post saved unfiled from the gone folder's view, focusing no other post", async () => {
    ;(fileStatusInBookmarkFolder as jest.Mock).mockResolvedValue(404)
    ;(bookmarkStatus as jest.Mock).mockResolvedValue(true)
    const other: StatusNote = {
      ...bookmarkedStatus,
      id: 'https://remote.example/users/author/statuses/other',
      bookmarkFolderId: 'folder-1'
    }
    const recipes = {
      id: 'folder-1',
      name: 'Recipes',
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z'
    }
    // An earlier test may have loaded this actor's store with no folders.
    setBookmarkFolders(actor.id, [recipes])
    window.history.replaceState(null, '', '/saved?folder=folder-1')
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[
          { ...bookmarkedStatus, bookmarkFolderId: 'folder-1' },
          other
        ]}
        folders={[recipes]}
        initialFolder="folder-1"
        initialNextMaxBookmarkId={null}
      />
    )

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Remove from saved' })[0]
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    await waitFor(() =>
      expect(
        document.querySelector(`[data-status-id="${bookmarkedStatus.id}"]`)
      ).toBeNull()
    )
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(
      screen.getByRole('button', { name: 'Remove from saved' })
    ).not.toHaveFocus()
  })

  it('shows a failed re-filing in the row, without saving it unfiled', async () => {
    ;(fileStatusInBookmarkFolder as jest.Mock).mockResolvedValue(503)
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[{ ...bookmarkedStatus, bookmarkFolderId: 'folder-1' }]}
        initialNextMaxBookmarkId={null}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t save it again.'
    )
    expect(bookmarkStatus).not.toHaveBeenCalled()
  })

  it('continues loading when a bookmark page has no readable statuses', async () => {
    ;(getBookmarks as jest.Mock)
      .mockResolvedValueOnce({
        statuses: [],
        nextMaxBookmarkId: 'bookmark-2',
        prevMinBookmarkId: null
      })
      .mockResolvedValueOnce({
        statuses: [bookmarkedStatus],
        nextMaxBookmarkId: null,
        prevMinBookmarkId: 'bookmark-2'
      })

    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[]}
        initialNextMaxBookmarkId="bookmark-1"
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

    await screen.findByText('Bookmarked post')
    expect(getBookmarks).toHaveBeenNthCalledWith(1, {
      maxBookmarkId: 'bookmark-1'
    })
    expect(getBookmarks).toHaveBeenNthCalledWith(2, {
      maxBookmarkId: 'bookmark-2'
    })
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('disconnects the observer when the load-more sentinel is removed', async () => {
    ;(getBookmarks as jest.Mock).mockResolvedValueOnce({
      statuses: [bookmarkedStatus],
      nextMaxBookmarkId: null,
      prevMinBookmarkId: null
    })

    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[]}
        initialNextMaxBookmarkId="bookmark-1"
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

    await screen.findByText('Bookmarked post')
    await waitFor(() => {
      expect(intersectionObserverDisconnect).toHaveBeenCalled()
    })
  })

  it('removes a boosted post when unbookmarking it', async () => {
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[boostedBookmarkedStatus]}
        initialNextMaxBookmarkId={null}
      />
    )

    expect(screen.getByText('Bookmarked post')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))

    await waitFor(() => {
      expect(screen.queryByText('Bookmarked post')).not.toBeInTheDocument()
    })
    expect(undoBookmarkStatus).toHaveBeenCalledWith({
      statusId: bookmarkedStatus.id
    })
    expect(
      screen.getAllByText('Removed from saved posts.').length
    ).toBeGreaterThan(0)
  })

  it('removes a nested boosted post when unbookmarking its root original', async () => {
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[nestedBoostedBookmarkedStatus]}
        initialNextMaxBookmarkId={null}
      />
    )

    expect(screen.getByText('Bookmarked post')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))

    await waitFor(() => {
      expect(screen.queryByText('Bookmarked post')).not.toBeInTheDocument()
    })
    expect(undoBookmarkStatus).toHaveBeenCalledWith({
      statusId: bookmarkedStatus.id
    })
    expect(
      screen.getAllByText('Removed from saved posts.').length
    ).toBeGreaterThan(0)
  })

  it('removes both direct and boosted representations when post is unbookmarked', async () => {
    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[bookmarkedStatus, boostedBookmarkedStatus]}
        initialNextMaxBookmarkId={null}
      />
    )

    const unbookmarkButtons = screen.getAllByRole('button', {
      name: 'Remove from saved'
    })
    expect(unbookmarkButtons).toHaveLength(2)

    fireEvent.click(unbookmarkButtons[0])

    await waitFor(() => {
      expect(screen.queryByText('Bookmarked post')).not.toBeInTheDocument()
    })
    expect(
      screen.getAllByText('Removed from saved posts.').length
    ).toBeGreaterThan(0)
  })

  it('preserves server-provided cursor for next-page loading after a post is removed', async () => {
    ;(getBookmarks as jest.Mock).mockResolvedValueOnce({
      statuses: [
        { ...bookmarkedStatus, id: 'next-bm-1', text: 'Second page post' }
      ],
      nextMaxBookmarkId: null,
      prevMinBookmarkId: 'cursor-1'
    })

    render(
      <BookmarksTimeline
        host="activities.local"
        currentActor={actor}
        currentTime={currentTime}
        statuses={[bookmarkedStatus]}
        initialNextMaxBookmarkId="cursor-1"
      />
    )

    // Remove the post by unbookmarking
    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))
    await waitFor(() => {
      expect(screen.queryByText('Bookmarked post')).not.toBeInTheDocument()
    })

    // Click load more - must use cursor-1, not reconstructed status ID
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

    await screen.findByText('Second page post')
    expect(getBookmarks).toHaveBeenCalledWith({
      maxBookmarkId: 'cursor-1'
    })
  })
})
