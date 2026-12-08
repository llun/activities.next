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

import {
  createBookmarkFolder,
  deleteBookmarkFolder,
  getBookmarkFolders,
  getBookmarks,
  setStatusBookmarkFolder
} from '@/lib/client'
import { resetBookmarkFolderStore } from '@/lib/components/bookmarks/bookmarkFolderStore'
import type { BookmarkFolderEntity } from '@/lib/services/bookmarks/bookmarkFolders'
import { StatusNote, StatusType } from '@/lib/types/domain/status'

import { BookmarksTimeline } from './BookmarksTimeline'

vi.mock('@/lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client')>()),
  bookmarkStatus: vi.fn(),
  undoBookmarkStatus: vi.fn(),
  getBookmarks: vi.fn(),
  getBookmarkFolders: vi.fn(),
  createBookmarkFolder: vi.fn(),
  renameBookmarkFolder: vi.fn(),
  deleteBookmarkFolder: vi.fn(),
  setStatusBookmarkFolder: vi.fn(),
  getRelationship: vi.fn().mockResolvedValue(null),
  getTranslationCapability: vi.fn().mockResolvedValue({
    enabled: false,
    defaultLanguage: null
  }),
  getTranslationLanguages: vi.fn().mockResolvedValue({})
}))

// What `useSearchParams` hands the page: a new object whenever the router's
// address changes.
const addressSearch = vi.hoisted(() => ({ current: new URLSearchParams() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => addressSearch.current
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

const filedStatus: StatusNote = {
  id: 'https://remote.example/users/author/statuses/filed',
  actorId: 'https://remote.example/users/author',
  actor: {
    ...actor,
    id: 'https://remote.example/users/author',
    username: 'author',
    domain: 'remote.example',
    name: 'Author'
  },
  to: [],
  cc: [],
  edits: [],
  isLocalActor: false,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://remote.example/@author/filed',
  text: 'A filed recipe',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: true,
  bookmarkFolderId: 'f-recipes',
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: []
}

const folder = (id: string, name: string): BookmarkFolderEntity => ({
  id,
  name,
  created_at: '2026-04-26T10:00:00.000Z',
  updated_at: '2026-04-26T10:00:00.000Z'
})

const FOLDERS = [folder('f-birding', 'Birding'), folder('f-recipes', 'Recipes')]

const unfiledStatus: StatusNote = {
  ...filedStatus,
  id: 'https://remote.example/users/author/statuses/unfiled',
  url: 'https://remote.example/@author/unfiled',
  text: 'An unfiled post',
  bookmarkFolderId: null
}

const firstPage = (...statuses: StatusNote[]) => ({
  statuses,
  nextMaxBookmarkId: null,
  prevMinBookmarkId: null
})

const timeline = (
  props: Partial<Parameters<typeof BookmarksTimeline>[0]> = {}
) => (
  <BookmarksTimeline
    host="activities.local"
    currentActor={actor}
    currentTime={currentTime}
    statuses={[]}
    initialNextMaxBookmarkId={null}
    {...props}
  />
)

// The server renders the page for its address, so a page given a folder is at
// that folder's address.
const renderTimeline = (
  props: Partial<Parameters<typeof BookmarksTimeline>[0]> = {}
) => {
  if (props.initialFolder) {
    window.history.replaceState(
      null,
      '',
      `/bookmarks?folder=${props.initialFolder}`
    )
  }
  return render(timeline(props))
}

const folderNav = () =>
  screen.queryByRole('navigation', { name: 'Saved post folders' })

const folderSelect = () => within(folderNav()!).getByRole('button')

// The router moves the address (a link, Back or Forward) and renders the page
// again.
const moveAddress = async (url: string, rerender: () => void) => {
  window.history.replaceState(null, '', url)
  addressSearch.current = new URLSearchParams(window.location.search)
  await act(async () => {
    rerender()
  })
}

const pickView = async (name: string) => {
  fireEvent.keyDown(within(folderNav()!).getByRole('button'), {
    key: 'ArrowDown'
  })
  const menu = await screen.findByRole('menu')
  await act(async () => {
    fireEvent.click(within(menu).getByRole('menuitem', { name }))
  })
}

describe('BookmarksTimeline folders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBookmarkFolderStore()
    window.history.replaceState(null, '', '/bookmarks')
    addressSearch.current = new URLSearchParams()
    // Reset, not only cleared: a test's unused `…Once` answers must not
    // reach the next test.
    ;(getBookmarks as jest.Mock).mockReset().mockResolvedValue({
      statuses: [],
      nextMaxBookmarkId: null,
      prevMinBookmarkId: null
    })
    for (const name of ['IntersectionObserver', 'ResizeObserver']) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        value: vi.fn().mockImplementation(function () {
          return { disconnect: vi.fn(), observe: vi.fn(), unobserve: vi.fn() }
        })
      })
    }
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    Reflect.deleteProperty(globalThis, 'IntersectionObserver')
    Reflect.deleteProperty(globalThis, 'ResizeObserver')
  })

  it('hides the folder select without folders and offers New folder', async () => {
    ;(createBookmarkFolder as jest.Mock).mockResolvedValue(
      folder('f-new', 'Read later')
    )
    renderTimeline()

    expect(folderNav()).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Manage folders' })
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('New folder'), {
      target: { value: 'Read later' }
    })
    // A real click focuses the button, which then disables while it saves.
    const create = within(dialog).getByRole('button', { name: 'Create' })
    create.focus()
    await act(async () => {
      fireEvent.click(create)
    })

    expect(createBookmarkFolder).toHaveBeenCalledWith('Read later')
    expect(
      within(dialog).getByRole('list', { name: 'Your saved post folders' })
    ).toHaveTextContent('Read later')
    // Ready for the next name, not dropped to the page.
    expect(within(dialog).getByLabelText('New folder')).toHaveFocus()
    // The open dialog hides the page from the accessibility tree.
    expect(
      screen.getByRole('navigation', {
        name: 'Saved post folders',
        hidden: true
      })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Manage folders', hidden: true })
    ).toBeInTheDocument()
  })

  it('filters in place and keeps ?folder= in step', async () => {
    renderTimeline({ folders: FOLDERS })

    expect(within(folderNav()!).getByRole('button')).toHaveTextContent(
      'All saved posts'
    )

    await pickView('Recipes')

    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'f-recipes' })
    expect(window.location.search).toBe('?folder=f-recipes')
    expect(await screen.findByText('This folder is empty')).toBeInTheDocument()

    await pickView('Unfiled')
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'none' })
    expect(window.location.search).toBe('?folder=none')
    expect(
      await screen.findByText('No unfiled saved posts')
    ).toBeInTheDocument()

    await pickView('All saved posts')
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: undefined })
    expect(window.location.search).toBe('')
  })

  it('replaces the address with a null state and adds no history entry', async () => {
    // The state the router stores on every entry, with its marker.
    window.history.replaceState({ __NA: true }, '', '/bookmarks#top')
    renderTimeline({ folders: FOLDERS })
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const pushState = vi.spyOn(window.history, 'pushState')
    const entries = window.history.length

    await pickView('Recipes')

    // The router takes its address from this write: path and hash are kept.
    expect(
      window.location.pathname + window.location.search + window.location.hash
    ).toBe('/bookmarks?folder=f-recipes#top')
    // Null, never the stored state: Next takes a state carrying its marker
    // for its own write and leaves the router on the old address.
    expect(replaceState).toHaveBeenCalledTimes(1)
    expect(replaceState).toHaveBeenCalledWith(null, '', expect.any(URL))
    expect(pushState).not.toHaveBeenCalled()
    expect(window.history.length).toBe(entries)
  })

  it('opens on the folder the page was given', () => {
    renderTimeline({
      folders: FOLDERS,
      initialFolder: 'f-recipes',
      statuses: [filedStatus]
    })

    expect(within(folderNav()!).getByRole('button')).toHaveTextContent(
      'Recipes'
    )
    expect(screen.getByText('A filed recipe')).toBeInTheDocument()
  })

  it('drops a post filed out of the folder on screen', async () => {
    ;(setStatusBookmarkFolder as jest.Mock).mockResolvedValue(true)
    renderTimeline({
      folders: FOLDERS,
      initialFolder: 'f-recipes',
      statuses: [filedStatus]
    })

    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), {
      key: 'ArrowDown'
    })
    const menu = await screen.findByRole('menu')
    fireEvent.keyDown(
      within(menu).getByRole('menuitem', { name: 'Save to folder' }),
      { key: 'ArrowRight' }
    )
    const submenu = await waitFor(() => {
      const menus = screen.getAllByRole('menu')
      expect(menus.length).toBeGreaterThan(1)
      return menus[menus.length - 1]
    })
    expect(
      within(submenu).getByRole('menuitemradio', { name: 'Recipes' })
    ).toHaveAttribute('aria-checked', 'true')
    await act(async () => {
      fireEvent.click(
        within(submenu).getByRole('menuitemradio', { name: 'Birding' })
      )
    })

    expect(setStatusBookmarkFolder).toHaveBeenCalledWith({
      statusId: filedStatus.id,
      folderId: 'f-birding'
    })
    await waitFor(() =>
      expect(screen.queryByText('A filed recipe')).not.toBeInTheDocument()
    )
  })

  it('deletes a folder after the confirmation and leaves it when it was open', async () => {
    ;(deleteBookmarkFolder as jest.Mock).mockResolvedValue(true)
    renderTimeline({ folders: FOLDERS, initialFolder: 'f-recipes' })

    fireEvent.click(screen.getByRole('button', { name: 'Manage folders' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete Recipes' })
    )
    expect(dialog).toHaveTextContent(
      'Bookmarks in this folder stay in All saved posts.'
    )
    expect(deleteBookmarkFolder).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Delete folder' })
      )
    })

    expect(deleteBookmarkFolder).toHaveBeenCalledWith('f-recipes')
    expect(
      within(dialog).getByRole('list', { name: 'Your saved post folders' })
    ).not.toHaveTextContent('Recipes')
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: undefined })
    expect(window.location.search).toBe('')
  })

  const deleteFolderInDialog = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Manage folders' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(
      within(dialog).getByRole('button', { name: `Delete ${name}` })
    )
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Delete folder' })
      )
    })
    return dialog
  }

  const closeDialog = async () => {
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
  }

  it("unfiles the deleted folder's posts on screen", async () => {
    ;(deleteBookmarkFolder as jest.Mock).mockResolvedValue(true)
    renderTimeline({ folders: FOLDERS, statuses: [filedStatus] })

    await deleteFolderInDialog('Recipes')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )

    // Still All saved posts, so the feed is not refetched.
    expect(getBookmarks).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), {
      key: 'ArrowDown'
    })
    const menu = await screen.findByRole('menu')
    fireEvent.keyDown(
      within(menu).getByRole('menuitem', { name: 'Save to folder' }),
      { key: 'ArrowRight' }
    )
    const submenu = await waitFor(() => {
      const menus = screen.getAllByRole('menu')
      expect(menus.length).toBeGreaterThan(1)
      return menus[menus.length - 1]
    })
    expect(
      within(submenu).getByRole('menuitemradio', { name: 'No folder' })
    ).toHaveAttribute('aria-checked', 'true')
  })

  it('reads Unfiled again when a folder is deleted while it is open', async () => {
    ;(deleteBookmarkFolder as jest.Mock).mockResolvedValue(true)
    ;(getBookmarks as jest.Mock).mockResolvedValue({
      statuses: [{ ...filedStatus, bookmarkFolderId: null }],
      nextMaxBookmarkId: null,
      prevMinBookmarkId: null
    })
    renderTimeline({ folders: FOLDERS, initialFolder: 'none' })

    await deleteFolderInDialog('Recipes')

    expect(getBookmarks).toHaveBeenCalledTimes(1)
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'none' })
    expect(
      await screen.findByText('A filed recipe', {}, { timeout: 2000 })
    ).toBeInTheDocument()
  })

  it('drops a ?folder= the server could not find', () => {
    window.history.replaceState(null, '', '/bookmarks?folder=deleted-folder')

    renderTimeline({ folders: FOLDERS })

    expect(window.location.search).toBe('')
  })

  // A refresh renders the page again for the current address and can answer
  // All saved posts while a folder is open (deleted elsewhere, or picked while
  // the refresh was in flight): the address keeps naming what is on screen.
  it('keeps ?folder= when a refresh answers All saved posts under an open folder', () => {
    window.history.replaceState(null, '', '/bookmarks?folder=f-recipes')
    const { rerender } = renderTimeline({
      folders: FOLDERS,
      initialFolder: 'f-recipes'
    })

    rerender(timeline({ folders: FOLDERS }))

    expect(within(folderNav()!).getByRole('button')).toHaveTextContent(
      'Recipes'
    )
    expect(window.location.search).toBe('?folder=f-recipes')
  })

  it("opens All saved posts when the sidebar's Bookmarks link changes the address", async () => {
    const { rerender } = renderTimeline({
      folders: FOLDERS,
      initialFolder: 'f-recipes',
      statuses: [filedStatus]
    })
    ;(getBookmarks as jest.Mock).mockResolvedValue(firstPage(unfiledStatus))

    // A navigation: the server answers All saved posts for the new address.
    await moveAddress('/bookmarks', () =>
      rerender(timeline({ folders: FOLDERS }))
    )

    expect(folderSelect()).toHaveTextContent('All saved posts')
    // Read again, as a pick in the select is.
    expect(getBookmarks).toHaveBeenCalledTimes(1)
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: undefined })
    expect(await screen.findByText('An unfiled post')).toBeInTheDocument()
    expect(screen.queryByText('A filed recipe')).not.toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('opens the folder Back or Forward lands on', async () => {
    const props = { folders: FOLDERS, initialFolder: 'f-birding' }
    const { rerender } = renderTimeline(props)
    ;(getBookmarks as jest.Mock).mockResolvedValue(firstPage(filedStatus))

    // The router shows the page it kept: the server sends nothing new.
    await moveAddress('/bookmarks?folder=f-recipes', () =>
      rerender(timeline(props))
    )

    expect(folderSelect()).toHaveTextContent('Recipes')
    expect(getBookmarks).toHaveBeenCalledTimes(1)
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'f-recipes' })
    expect(await screen.findByText('A filed recipe')).toBeInTheDocument()
    expect(window.location.search).toBe('?folder=f-recipes')

    await moveAddress('/bookmarks?folder=none', () => rerender(timeline(props)))

    expect(folderSelect()).toHaveTextContent('Unfiled')
    expect(getBookmarks).toHaveBeenCalledTimes(2)
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'none' })
    expect(window.location.search).toBe('?folder=none')
  })

  it('opens the folder in the address on a page the router kept', async () => {
    // Back from another page: the kept page was rendered for All saved posts.
    window.history.replaceState(null, '', '/bookmarks?folder=f-recipes')
    addressSearch.current = new URLSearchParams(window.location.search)
    ;(getBookmarks as jest.Mock).mockResolvedValue(firstPage(filedStatus))

    await act(async () => {
      renderTimeline({ folders: FOLDERS, statuses: [unfiledStatus] })
    })

    expect(folderSelect()).toHaveTextContent('Recipes')
    expect(getBookmarks).toHaveBeenCalledTimes(1)
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'f-recipes' })
    expect(await screen.findByText('A filed recipe')).toBeInTheDocument()
    expect(screen.queryByText('An unfiled post')).not.toBeInTheDocument()
    expect(window.location.search).toBe('?folder=f-recipes')
  })

  it('opens All saved posts and drops ?folder= when Back lands on a folder that is gone', async () => {
    const props = { folders: FOLDERS, initialFolder: 'f-birding' }
    const { rerender } = renderTimeline(props)

    await moveAddress('/bookmarks?folder=deleted-folder', () =>
      rerender(timeline(props))
    )

    expect(folderSelect()).toHaveTextContent('All saved posts')
    expect(getBookmarks).toHaveBeenCalledTimes(1)
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: undefined })
    expect(window.location.search).toBe('')
  })

  it('drops ?folder= when Back lands on a folder that is gone while All saved posts is open', async () => {
    const props = { folders: FOLDERS }
    const { rerender } = renderTimeline(props)

    await moveAddress('/bookmarks?folder=deleted-folder', () =>
      rerender(timeline(props))
    )

    expect(folderSelect()).toHaveTextContent('All saved posts')
    // All saved posts is already on screen: nothing is read again.
    expect(getBookmarks).not.toHaveBeenCalled()
    expect(window.location.search).toBe('')
  })

  it('opens All saved posts when Back lands on Unfiled and the last folder is gone', async () => {
    ;(deleteBookmarkFolder as jest.Mock).mockResolvedValue(true)
    const props = { folders: [folder('f-recipes', 'Recipes')] }
    const { rerender } = renderTimeline(props)
    await deleteFolderInDialog('Recipes')
    await closeDialog()

    await moveAddress('/bookmarks?folder=none', () => rerender(timeline(props)))

    // Unfiled would be a view with no folder select to leave it by.
    expect(folderNav()).not.toBeInTheDocument()
    expect(screen.getByText('No saved posts yet')).toBeInTheDocument()
    expect(getBookmarks).not.toHaveBeenCalled()
    expect(window.location.search).toBe('')
  })

  it('opens a folder made on the page when Back lands on it', async () => {
    ;(createBookmarkFolder as jest.Mock).mockResolvedValue(
      folder('f-new', 'Read later')
    )
    const props = { folders: FOLDERS }
    const { rerender } = renderTimeline(props)
    fireEvent.click(screen.getByRole('button', { name: 'Manage folders' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('New folder'), {
      target: { value: 'Read later' }
    })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    })
    await closeDialog()

    // The router's kept page still has the list from before the folder.
    await moveAddress('/bookmarks?folder=f-new', () =>
      rerender(timeline(props))
    )

    expect(folderSelect()).toHaveTextContent('Read later')
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'f-new' })
    expect(window.location.search).toBe('?folder=f-new')
  })

  it('keeps the folder the address ended on when an earlier read answers late', async () => {
    const props = { folders: FOLDERS }
    const { rerender } = renderTimeline(props)
    let finishRecipes: (value: unknown) => void = () => {}
    ;(getBookmarks as jest.Mock)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRecipes = resolve
          })
      )
      .mockResolvedValueOnce(firstPage(unfiledStatus))

    await moveAddress('/bookmarks?folder=f-recipes', () =>
      rerender(timeline(props))
    )
    await moveAddress('/bookmarks?folder=none', () => rerender(timeline(props)))
    await act(async () => {
      finishRecipes(firstPage(filedStatus))
    })

    expect(folderSelect()).toHaveTextContent('Unfiled')
    expect(screen.getByText('An unfiled post')).toBeInTheDocument()
    expect(screen.queryByText('A filed recipe')).not.toBeInTheDocument()
  })

  it('opens All saved posts for a repeated ?folder=, as the server does', async () => {
    window.history.replaceState(
      null,
      '',
      '/bookmarks?folder=f-recipes&folder=f-birding'
    )

    renderTimeline({ folders: FOLDERS, statuses: [unfiledStatus] })

    expect(folderSelect()).toHaveTextContent('All saved posts')
    expect(getBookmarks).not.toHaveBeenCalled()
    expect(window.location.search).toBe('')
  })

  it("does not read a folder again when the router reports the page's own address write", async () => {
    const props = { folders: FOLDERS }
    const { rerender } = renderTimeline(props)
    await pickView('Recipes')

    // Next takes its address from the pick's write and tells the page.
    await moveAddress('/bookmarks?folder=f-recipes', () =>
      rerender(timeline(props))
    )

    expect(folderSelect()).toHaveTextContent('Recipes')
    expect(getBookmarks).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe('?folder=f-recipes')
  })

  it('drops a page two that was in flight when the same view was read again', async () => {
    ;(deleteBookmarkFolder as jest.Mock).mockResolvedValue(true)
    const unfiledOne = { ...filedStatus, bookmarkFolderId: null }
    const stalePageTwo = {
      ...filedStatus,
      id: 'https://remote.example/users/author/statuses/stale',
      url: 'https://remote.example/@author/stale',
      text: 'Stale page two',
      bookmarkFolderId: null
    }
    let finishPageTwo: (value: unknown) => void = () => {}
    ;(getBookmarks as jest.Mock)
      // The load-more for Unfiled, still in flight...
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishPageTwo = resolve
          })
      )
      // ...when the delete reads Unfiled again.
      .mockResolvedValueOnce({
        statuses: [unfiledOne],
        nextMaxBookmarkId: null,
        prevMinBookmarkId: null
      })
    renderTimeline({
      folders: FOLDERS,
      initialFolder: 'none',
      statuses: [unfiledOne],
      initialNextMaxBookmarkId: 'bookmark-old-cursor'
    })

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await deleteFolderInDialog('Recipes')
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'none' })
    await act(async () => {
      finishPageTwo({
        statuses: [stalePageTwo],
        nextMaxBookmarkId: 'bookmark-older-cursor',
        prevMinBookmarkId: null
      })
    })

    expect(screen.getAllByText('A filed recipe')).toHaveLength(1)
    expect(screen.queryByText('Stale page two')).not.toBeInTheDocument()
    // The fresh page had no cursor, and the stale one does not bring one back.
    expect(
      screen.queryByRole('button', { name: 'Load more', hidden: true })
    ).toBeNull()
  })

  it('retries a failed switch, from the Alert or by picking the view again', async () => {
    ;(getBookmarks as jest.Mock)
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('still offline'))
      .mockResolvedValueOnce({
        statuses: [],
        nextMaxBookmarkId: null,
        prevMinBookmarkId: null
      })
    renderTimeline({ folders: FOLDERS })

    await pickView('Recipes')
    expect(
      await screen.findByText(
        "Couldn't load these saved posts. Please try again."
      )
    ).toBeInTheDocument()

    await pickView('Recipes')
    expect(getBookmarks).toHaveBeenCalledTimes(2)
    expect(
      await screen.findByText(
        "Couldn't load these saved posts. Please try again."
      )
    ).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    expect(getBookmarks).toHaveBeenCalledTimes(3)
    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: 'f-recipes' })
    expect(await screen.findByText('This folder is empty')).toBeInTheDocument()
  })

  it('goes to All saved posts when the last folder is deleted from Unfiled', async () => {
    ;(deleteBookmarkFolder as jest.Mock).mockResolvedValue(true)
    window.history.replaceState(null, '', '/bookmarks?folder=none')
    renderTimeline({
      folders: [folder('f-recipes', 'Recipes')],
      initialFolder: 'none'
    })

    await deleteFolderInDialog('Recipes')

    expect(getBookmarks).toHaveBeenLastCalledWith({ folderId: undefined })
    expect(window.location.search).toBe('')
    expect(
      screen.queryByRole('navigation', {
        name: 'Saved post folders',
        hidden: true
      })
    ).not.toBeInTheDocument()
    expect(await screen.findByText('No saved posts yet')).toBeInTheDocument()
  })

  it('keeps a folder made on the page when a back navigation brings the old list', async () => {
    ;(createBookmarkFolder as jest.Mock).mockResolvedValue(
      folder('f-new', 'Read later')
    )
    ;(getBookmarkFolders as jest.Mock).mockResolvedValue([
      ...FOLDERS,
      folder('f-new', 'Read later')
    ])
    renderTimeline({ folders: FOLDERS })
    fireEvent.click(screen.getByRole('button', { name: 'Manage folders' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('New folder'), {
      target: { value: 'Read later' }
    })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    })
    cleanup()

    // The router cache renders the page again with the list it first had.
    renderTimeline({ folders: FOLDERS })
    fireEvent.keyDown(within(folderNav()!).getByRole('button'), {
      key: 'ArrowDown'
    })
    const menu = await screen.findByRole('menu')

    expect(
      within(menu).getByRole('menuitem', { name: 'Read later' })
    ).toBeInTheDocument()
  })
})
