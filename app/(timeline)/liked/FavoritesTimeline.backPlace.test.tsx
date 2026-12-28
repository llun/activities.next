/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react'

import { getFavourites } from '@/lib/client'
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
import type { ActorProfile } from '@/lib/types/domain/actor'

import { FavoritesTimeline } from './FavoritesTimeline'

vi.mock('@/lib/client', () => ({ getFavourites: vi.fn(), likeStatus: vi.fn() }))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('@/lib/testing/statusRows')).StatusRows
}))

const [one, two, three, four] = ['1', '2', '3', '4'].map((text) =>
  createListedStatus(text, { isActorLiked: true })
)

const renderPage = () =>
  render(
    <FavoritesTimeline
      host="local.example"
      statuses={[one]}
      initialNextMaxFavouriteId="favourite-1"
      currentTime={1_779_664_800_000}
      currentActor={
        { id: 'https://local.example/users/viewer' } as ActorProfile
      }
    />
  )

describe('FavoritesTimeline on Back', () => {
  const getPage = vi.mocked(getFavourites)
  let navigation: FakeNavigation

  beforeEach(() => {
    forgetListPlaces()
    getPage.mockReset()
    window.scrollTo = vi.fn()
    navigation = installFakeNavigation('/liked')
  })

  afterEach(() => uninstallFakeNavigation())

  it('shows the pages it had without the posts unliked since', async () => {
    getPage.mockResolvedValueOnce({
      statuses: [two, three],
      nextMaxFavouriteId: 'favourite-3'
    } as Awaited<ReturnType<typeof getFavourites>>)
    const { unmount } = renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 3')

    // One unliked in the list, one on its own page.
    fireEvent.click(screen.getByRole('button', { name: 'Unlike 1' }))
    act(() => {
      navigation.push('/post')
      unmount()
    })
    updateListPlaces(three.id, (target) => ({ ...target, isActorLiked: false }))
    act(() => navigation.go(-1))
    renderPage()
    expect(getRowTexts()).toEqual(['2'])

    getPage.mockResolvedValueOnce({
      statuses: [four],
      nextMaxFavouriteId: null
    } as Awaited<ReturnType<typeof getFavourites>>)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 4')
    expect(getPage).toHaveBeenLastCalledWith({ maxFavouriteId: 'favourite-3' })
    expect(getRowTexts()).toEqual(['2', '4'])
  })
})
