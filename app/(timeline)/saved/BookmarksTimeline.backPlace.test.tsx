/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { getBookmarks } from '@/lib/client'
import {
  forgetListPlaces,
  updateListPlaces
} from '@/lib/client/listPlaceChanges'
import { withBookmarkChange } from '@/lib/components/posts/statusArray'
import {
  type FakeNavigation,
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import { createListedStatus, getRowTexts } from '@/lib/testing/statusRows'
import type { ActorProfile } from '@/lib/types/domain/actor'

import { BookmarksTimeline } from './BookmarksTimeline'

vi.mock('@/lib/client', () => ({
  getBookmarks: vi.fn(),
  bookmarkStatus: vi.fn()
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => null
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('@/lib/testing/statusRows')).StatusRows
}))

const FOLDER = 'folder-1'
const saved = (text: string) =>
  createListedStatus(text, {
    isActorBookmarked: true,
    bookmarkFolderId: FOLDER
  })
const folders = [
  { id: FOLDER, name: 'Races', created_at: '', updated_at: '' }
] as React.ComponentProps<typeof BookmarksTimeline>['folders']

// The page's own props stay those of the first visit: All saved posts.
const renderPage = () =>
  render(
    <BookmarksTimeline
      host="local.example"
      statuses={[saved('all')]}
      initialNextMaxBookmarkId="bookmark-all"
      currentTime={1_779_664_800_000}
      currentActor={
        { id: 'https://local.example/users/viewer' } as ActorProfile
      }
      folders={folders}
    />
  )

describe('BookmarksTimeline on Back', () => {
  const getPage = vi.mocked(getBookmarks)
  let navigation: FakeNavigation

  beforeEach(() => {
    forgetListPlaces()
    getPage.mockReset()
    window.scrollTo = vi.fn()
    navigation = installFakeNavigation(`/saved?folder=${FOLDER}`)
  })

  afterEach(() => uninstallFakeNavigation())

  it('shows the folder and pages it had, without posts taken out since', async () => {
    getPage
      .mockResolvedValueOnce({
        statuses: [saved('1'), saved('2')],
        nextMaxBookmarkId: 'bookmark-2'
      } as Awaited<ReturnType<typeof getBookmarks>>)
      .mockResolvedValueOnce({
        statuses: [saved('3'), saved('4')],
        nextMaxBookmarkId: 'bookmark-4'
      } as Awaited<ReturnType<typeof getBookmarks>>)
    const { unmount } = renderPage()
    await screen.findByText('Delete 2')
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 4')

    // One unsaved in the list, one moved to another folder and one unsaved on
    // their own pages.
    // The real button tells the kept lists too.
    updateListPlaces(saved('1').id, (target) =>
      withBookmarkChange(target, false)
    )
    fireEvent.click(screen.getByRole('button', { name: 'Unsave 1' }))
    act(() => {
      navigation.push('/post')
      unmount()
    })
    updateListPlaces(saved('2').id, (target) =>
      withBookmarkChange(target, true, null)
    )
    updateListPlaces(saved('3').id, (target) =>
      withBookmarkChange(target, false)
    )
    act(() => {
      navigation.go(-1)
      window.history.replaceState(null, '', `/saved?folder=${FOLDER}`)
    })
    renderPage()
    expect(getRowTexts()).toEqual(['4'])
    // The folder was not read again.
    expect(getPage).toHaveBeenCalledTimes(2)

    getPage.mockResolvedValueOnce({
      statuses: [saved('5')],
      nextMaxBookmarkId: null
    } as Awaited<ReturnType<typeof getBookmarks>>)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(getRowTexts()).toEqual(['4', '5']))
    expect(getPage).toHaveBeenLastCalledWith({
      maxBookmarkId: 'bookmark-4',
      folderId: FOLDER
    })
  })
})
