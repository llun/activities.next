/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react'

import { getHashtagTimeline } from '@/lib/client'
import {
  forgetListPlaces,
  updateListPlaces
} from '@/lib/client/listPlaceChanges'
import {
  type FakeNavigation,
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import { createListedStatus, getRowTexts } from '@/lib/testing/statusRows'

import { HashtagTimeline } from './HashtagTimeline'

vi.mock('@/lib/client', () => ({
  getHashtagTimeline: vi.fn(),
  setHashtagFollowed: vi.fn()
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('@/lib/testing/statusRows')).StatusRows
}))

const [one, two, three, four] = ['1', '2', '3', '4'].map((text) =>
  createListedStatus(text)
)

const renderPage = (tag = 'trail') =>
  render(
    <HashtagTimeline
      tag={tag}
      feedUrl={`https://local.example/tags/${tag}.rss`}
      host="local.example"
      statuses={[one]}
      nextMaxStatusId={one.id}
      postCount={4}
      currentTime={1_779_664_800_000}
    />
  )

describe('HashtagTimeline on Back', () => {
  const getPage = vi.mocked(getHashtagTimeline)
  let navigation: FakeNavigation

  beforeEach(() => {
    forgetListPlaces()
    getPage.mockReset()
    window.scrollTo = vi.fn()
    navigation = installFakeNavigation('/tags/trail')
  })

  afterEach(() => uninstallFakeNavigation())

  const loadTwoPagesAndOpenPost = async () => {
    getPage.mockResolvedValueOnce({
      statuses: [two, three],
      nextMaxStatusId: three.id
    })
    const { unmount } = renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 3')
    act(() => {
      navigation.push('/post')
      unmount()
    })
  }

  it('shows the pages it had and goes on from the last one', async () => {
    await loadTwoPagesAndOpenPost()
    act(() => navigation.go(-1))
    renderPage()
    expect(getRowTexts()).toEqual(['1', '2', '3'])

    getPage.mockResolvedValueOnce({ statuses: [four], nextMaxStatusId: null })
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 4')
    expect(getPage).toHaveBeenLastCalledWith({
      tag: 'trail',
      maxStatusId: three.id
    })
    expect(getRowTexts()).toEqual(['1', '2', '3', '4'])
  })

  it('leaves out a post deleted on its own page and still pages on', async () => {
    await loadTwoPagesAndOpenPost()
    updateListPlaces(three.id, null)
    act(() => navigation.go(-1))
    renderPage()
    expect(getRowTexts()).toEqual(['1', '2'])

    getPage.mockResolvedValueOnce({ statuses: [four], nextMaxStatusId: null })
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 4')
    expect(getPage).toHaveBeenLastCalledWith({
      tag: 'trail',
      maxStatusId: two.id
    })
  })

  it('reads the list again after someone was hidden from it', async () => {
    getPage.mockResolvedValueOnce({
      statuses: [two, three],
      nextMaxStatusId: three.id
    })
    const { unmount } = renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 3')
    act(() => forgetListPlaces())
    act(() => {
      navigation.push('/post')
      unmount()
    })
    act(() => navigation.go(-1))
    renderPage()
    expect(getRowTexts()).toEqual(['1'])
  })

  it('starts from the first page from a link, and for another hashtag', async () => {
    await loadTwoPagesAndOpenPost()
    const linked = renderPage()
    expect(getRowTexts()).toEqual(['1'])
    linked.unmount()

    act(() => navigation.go(-1))
    renderPage('river')
    expect(getRowTexts()).toEqual(['1'])
  })
})
