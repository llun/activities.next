/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react'

import { getListTimeline } from '@/lib/client'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import {
  type FakeNavigation,
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import { createListedStatus, getRowTexts } from '@/lib/testing/statusRows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { ListEntity } from '@/lib/types/mastodon/list'

import { ListTimeline } from './ListTimeline'

vi.mock('@/lib/client', () => ({ getListTimeline: vi.fn() }))

vi.mock('@/lib/components/posts/timeline-feed', async () => ({
  TimelineFeed: (await import('@/lib/testing/statusRows')).StatusRows
}))

const [one, two, three] = ['1', '2', '3'].map((text) =>
  createListedStatus(text)
)
const list: ListEntity = {
  id: 'list-1',
  title: 'Runners',
  replies_policy: 'list',
  exclusive: false
}

const renderPage = () =>
  render(
    <ListTimeline
      host="local.example"
      list={list}
      memberCount={1}
      statuses={[one]}
      currentTime={1_779_664_800_000}
      currentActor={
        { id: 'https://local.example/users/viewer' } as ActorProfile
      }
    />
  )

describe('ListTimeline on Back', () => {
  const getPage = vi.mocked(getListTimeline)
  let navigation: FakeNavigation

  beforeEach(() => {
    forgetListPlaces()
    getPage.mockReset()
    window.scrollTo = vi.fn()
    navigation = installFakeNavigation('/feeds/list-1')
  })

  afterEach(() => uninstallFakeNavigation())

  it('shows the pages it had and goes on from the last one', async () => {
    getPage.mockResolvedValueOnce({
      statuses: [two],
      nextMaxStatusId: two.id
    } as Awaited<ReturnType<typeof getListTimeline>>)
    const { unmount } = renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 2')
    act(() => {
      navigation.push('/post')
      unmount()
    })
    act(() => navigation.go(-1))

    const back = renderPage()
    expect(getRowTexts()).toEqual(['1', '2'])
    getPage.mockResolvedValueOnce({
      statuses: [three],
      nextMaxStatusId: null
    } as Awaited<ReturnType<typeof getListTimeline>>)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Delete 3')
    expect(getPage).toHaveBeenLastCalledWith({
      listId: 'list-1',
      maxStatusId: two.id
    })
    expect(getRowTexts()).toEqual(['1', '2', '3'])

    // The end of the feed is remembered as well.
    act(() => {
      navigation.push('/post')
      back.unmount()
    })
    act(() => navigation.go(-1))
    renderPage()
    expect(getRowTexts()).toEqual(['1', '2', '3'])
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })
})
