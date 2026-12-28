/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { getAccountStatusesPage, getActorStatuses } from '@/lib/client'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import {
  type FakeNavigation,
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import type { ProfileTab } from '@/lib/types/domain/profileTabs'

import { ActorTimelines } from './ActorTimelines'
import {
  FIXED_CURRENT_TIME,
  createFitnessStatus,
  createReplyStatus,
  createStatus,
  currentActorProfile
} from './ActorTimelines.testUtils'

vi.mock('@/lib/client', () => ({
  getActorStatuses: vi.fn(),
  getAccountStatusesPage: vi.fn()
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('./ActorTimelines.testUtils')).MockPosts
}))

vi.mock('@/lib/components/posts/timeline-feed', async () => ({
  TimelineFeed: (await import('./ActorTimelines.testUtils')).MockPosts
}))

const id = (name: string) => `https://local.example/statuses/${name}`
const pinned = [createStatus(id('pin'))]
const firstPage = [createStatus(id('post-1'))]

const renderProfile = (
  props: Partial<React.ComponentProps<typeof ActorTimelines>> = {}
) =>
  render(
    <ActorTimelines
      host="local.example"
      actorId="https://local.example/users/author"
      statuses={firstPage}
      pinnedStatuses={pinned}
      repliesTabStatusIds={[]}
      attachments={[]}
      currentTime={FIXED_CURRENT_TIME}
      currentActor={currentActorProfile}
      hasFitnessData
      statusPagination={{
        nextPageUrl: null,
        prevPageUrl: null,
        nextMaxStatusId: id('post-1')
      }}
      {...props}
    />
  )

describe('ActorTimelines on Back', () => {
  const getPage = vi.mocked(getAccountStatusesPage)
  let navigation: FakeNavigation

  beforeEach(() => {
    forgetListPlaces()
    getPage.mockReset()
    window.scrollTo = vi.fn()
    navigation = installFakeNavigation('/@author')
  })

  afterEach(() => uninstallFakeNavigation())

  const openTab = (name: string) =>
    fireEvent.click(screen.getByRole('radio', { name }))
  const loadMore = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))

  /** Opens a post from the tab and comes back to the page the router kept. */
  const leaveAndReturn = (
    unmount: () => void,
    tab?: ProfileTab,
    props: Parameters<typeof renderProfile>[0] = {}
  ) => {
    act(() => {
      navigation.push('/post')
      unmount()
    })
    act(() => {
      navigation.go(-1)
      if (tab) window.history.replaceState(null, '', `/@author?tab=${tab}`)
    })
    return renderProfile(props)
  }

  const loadSecondPage = async () => {
    getPage.mockResolvedValueOnce({
      statuses: [createStatus(id('post-2')), createReplyStatus(id('reply-2'))],
      nextMaxStatusId: id('reply-2'),
      repliesTabStatusIds: [id('reply-2')]
    })
    const view = renderProfile()
    loadMore()
    await screen.findByText(id('post-2'))
    return view
  }

  it('shows the posts, pins and Replies it had, and pages on', async () => {
    const { unmount } = await loadSecondPage()
    fireEvent.click(screen.getByTestId(`trigger-like-${id('pin')}`))
    openTab('Replies')
    leaveAndReturn(unmount, 'replies')

    expect(screen.getByRole('radio', { name: 'Replies' })).toBeChecked()
    expect(screen.getByText(id('reply-2'))).toBeInTheDocument()

    openTab('Posts')
    expect(screen.getByText(id('post-1'))).toBeInTheDocument()
    expect(screen.getByText(id('post-2'))).toBeInTheDocument()
    expect(screen.queryByText(id('reply-2'))).not.toBeInTheDocument()
    expect(screen.getByTestId(`like-flag-${id('pin')}`)).toHaveTextContent(
      'true:1'
    )

    getPage.mockResolvedValueOnce({
      statuses: [createStatus(id('post-3'))],
      nextMaxStatusId: null,
      repliesTabStatusIds: []
    })
    loadMore()
    await screen.findByText(id('post-3'))
    expect(getPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ maxStatusId: id('reply-2') })
    )
  })

  it('takes new pins from the server over the ones it kept', async () => {
    const { unmount } = await loadSecondPage()
    leaveAndReturn(unmount, undefined, {
      pinnedStatuses: [createStatus(id('new-pin'))]
    })
    expect(screen.getByText(id('new-pin'))).toBeInTheDocument()
    expect(screen.queryByText(id('pin'))).not.toBeInTheDocument()
    expect(screen.getByText(id('post-2'))).toBeInTheDocument()
  })

  it('shows the Fitness tab’s own list and pages on', async () => {
    getPage
      .mockResolvedValueOnce({
        statuses: [createFitnessStatus(id('run-1'))],
        nextMaxStatusId: id('run-1'),
        repliesTabStatusIds: []
      })
      .mockResolvedValueOnce({
        statuses: [createFitnessStatus(id('run-2'))],
        nextMaxStatusId: id('run-2'),
        repliesTabStatusIds: []
      })
    const { unmount } = renderProfile()
    openTab('Fitness')
    await screen.findByText(id('run-1'))
    loadMore()
    await screen.findByText(id('run-2'))

    leaveAndReturn(unmount, 'fitness')
    expect(screen.getByText(id('run-1'))).toBeInTheDocument()
    expect(screen.getByText(id('run-2'))).toBeInTheDocument()
    expect(getPage).toHaveBeenCalledTimes(2)

    getPage.mockResolvedValueOnce({
      statuses: [createFitnessStatus(id('run-3'))],
      nextMaxStatusId: null,
      repliesTabStatusIds: []
    })
    loadMore()
    await screen.findByText(id('run-3'))
    expect(getPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ onlyFitness: true, maxStatusId: id('run-2') })
    )
  })

  it('keeps the outbox page of an account on another server', async () => {
    const statusPagination = {
      nextPageUrl: 'https://remote.example/outbox?page=2',
      prevPageUrl: null
    }
    vi.mocked(getActorStatuses).mockResolvedValueOnce({
      statuses: [createStatus(id('remote-2'))],
      nextPageUrl: 'https://remote.example/outbox?page=3',
      prevPageUrl: null
    } as Awaited<ReturnType<typeof getActorStatuses>>)
    const { unmount } = renderProfile({ statusPagination })
    loadMore()
    await screen.findByText(id('remote-2'))

    leaveAndReturn(unmount, undefined, { statusPagination })
    expect(screen.getByText(id('remote-2'))).toBeInTheDocument()
    vi.mocked(getActorStatuses).mockResolvedValueOnce({
      statuses: [createStatus(id('remote-3'))],
      nextPageUrl: null,
      prevPageUrl: null
    } as Awaited<ReturnType<typeof getActorStatuses>>)
    loadMore()
    await screen.findByText(id('remote-3'))
    expect(getActorStatuses).toHaveBeenLastCalledWith(
      expect.objectContaining({
        pageUrl: 'https://remote.example/outbox?page=3'
      })
    )
  })

  it('shows nothing it kept to another profile or a signed-out visitor', async () => {
    const { unmount } = await loadSecondPage()
    leaveAndReturn(unmount, undefined, { currentActor: undefined })
    expect(screen.getByText(id('post-1'))).toBeInTheDocument()
    expect(screen.queryByText(id('post-2'))).not.toBeInTheDocument()
  })
})
