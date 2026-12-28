/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { getTimeline, hideGetStarted } from '@/lib/client'
import { clearAllOfflineData } from '@/lib/client/offline'
import { createDeferred } from '@/lib/testing/deferred'
import type { Status } from '@/lib/types/domain/status'

import { MainPageTimeline } from './MainPageTimeline'
import {
  FIXED_CURRENT_TIME,
  createAnnounceStatus,
  createStatus,
  installIntersectionObserver,
  profile,
  resetIntersectionObserver
} from './MainPageTimeline.testUtils'

const router = { push: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => router }))

vi.mock('@/lib/client', () => ({
  getTimeline: vi.fn(),
  hideGetStarted: vi.fn()
}))

vi.mock('@/lib/components/announcements/useAnnouncements', () => ({
  useAnnouncements: () => ({ hasAnnouncements: false })
}))

vi.mock('@/lib/components/announcements/AnnouncementBanner', () => ({
  AnnouncementIconButton: () => null
}))

let postToCreate: Status
vi.mock('@/lib/components/post-box/post-box', () => ({
  PostBox: ({ onPostCreated }: { onPostCreated: (status: Status) => void }) => (
    <button onClick={() => onPostCreated(postToCreate)}>Send post</button>
  )
}))

vi.mock('@/lib/components/posts/timeline-feed', () => ({
  TimelineFeed: ({
    statuses,
    onPostDeleted
  }: {
    statuses: Status[]
    onPostDeleted: (status: Status) => void
  }) => (
    <>
      <p>{`Feed of ${statuses.length}`}</p>
      <button onClick={() => onPostDeleted(statuses[0])}>Delete first</button>
    </>
  )
}))

vi.mock('@/lib/components/scroll-to-top-button', () => ({
  ScrollToTopButton: () => null
}))

const nothingDone = { isFollowing: false, hasProfile: false, hasPosted: false }
const othersPost = createStatus('other', {
  actorId: 'https://remote.test/users/mira'
})

const renderTimeline = (
  statuses: Status[] = [],
  getStarted = nothingDone,
  // The module remembers who hid the list, so that test has its own profile.
  actorId = profile.id
) =>
  render(
    <MainPageTimeline
      host="activities.local"
      currentTime={FIXED_CURRENT_TIME}
      profile={{ ...profile, id: actorId }}
      isMediaUploadEnabled={false}
      statuses={statuses}
      initialNextMaxStatusId={null}
      getStarted={getStarted}
    />
  )

const findList = () => screen.findByRole('region', { name: 'Get started' })
const queryList = () => screen.queryByRole('region', { name: 'Get started' })

describe('MainPageTimeline Get started list', () => {
  beforeAll(() => {
    installIntersectionObserver()
  })

  beforeEach(async () => {
    await clearAllOfflineData()
    resetIntersectionObserver()
    router.refresh.mockReset()
    vi.mocked(getTimeline).mockReset()
    postToCreate = createStatus('first')
  })

  it('stands in for the empty panel', async () => {
    renderTimeline()

    expect(await findList()).toBeInTheDocument()
    expect(screen.queryByText('Your timeline is empty')).toBeNull()
  })

  it("stays above the member's first post, ticking its step at once", async () => {
    renderTimeline()
    const list = await findList()

    fireEvent.click(screen.getByRole('button', { name: 'Send post' }))

    // The same element: nothing is drawn again or moves.
    expect(queryList()).toBe(list)
    expect(
      screen.getByRole('heading', { name: 'Write your first post (done)' })
    ).toBeInTheDocument()
    expect(
      list.compareDocumentPosition(screen.getByText('Feed of 1')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('goes when that post was the last step', async () => {
    renderTimeline([], {
      isFollowing: true,
      hasProfile: true,
      hasPosted: false
    })
    await findList()

    fireEvent.click(screen.getByRole('button', { name: 'Send post' }))

    expect(queryList()).toBeNull()
    expect(screen.getByText('Feed of 1')).toBeInTheDocument()
  })

  it.each([
    ["somebody else's post", othersPost],
    [
      "the member's repost of one",
      createAnnounceStatus('repost', othersPost as never)
    ]
  ])('is not above %s', (_name, status) => {
    renderTimeline([status])

    expect(queryList()).toBeNull()
  })

  it("stays above the linked member's own Bluesky post", async () => {
    const ownBlueskyActorId = 'https://bsky.app/profile/did:plc:member'
    render(
      <MainPageTimeline
        host="activities.local"
        currentTime={FIXED_CURRENT_TIME}
        profile={profile}
        isMediaUploadEnabled={false}
        statuses={[createStatus('bluesky', { actorId: ownBlueskyActorId })]}
        getStarted={nothingDone}
        ownBlueskyActorId={ownBlueskyActorId}
      />
    )

    expect(await findList()).toBeInTheDocument()
  })

  it('shows the older posts of others the server finds among own posts', async () => {
    const [today, lastWeek] = [
      createStatus('today', { createdAt: FIXED_CURRENT_TIME }),
      createStatus('last-week', { createdAt: FIXED_CURRENT_TIME - 7000 })
    ]
    const between = { ...othersPost, createdAt: FIXED_CURRENT_TIME - 3000 }
    const props = {
      host: 'activities.local',
      currentTime: FIXED_CURRENT_TIME,
      profile,
      isMediaUploadEnabled: false
    }
    const { rerender } = render(
      <MainPageTimeline
        {...props}
        statuses={[today, lastWeek]}
        getStarted={nothingDone}
      />
    )
    await findList()

    rerender(
      <MainPageTimeline
        {...props}
        statuses={[today, between, lastWeek]}
        getStarted={null}
      />
    )

    expect(await screen.findByText('Feed of 3')).toBeInTheDocument()
    expect(getTimeline).not.toHaveBeenCalled()
  })

  it('keeps a post sent since the server read that page', async () => {
    const props = {
      host: 'activities.local',
      currentTime: FIXED_CURRENT_TIME,
      profile,
      isMediaUploadEnabled: false
    }
    const older = { ...othersPost, createdAt: 1 }
    const { rerender } = render(
      <MainPageTimeline {...props} statuses={[]} getStarted={nothingDone} />
    )
    await findList()
    fireEvent.click(screen.getByRole('button', { name: 'Send post' }))
    expect(screen.getByText('Feed of 1')).toBeInTheDocument()

    rerender(
      <MainPageTimeline {...props} statuses={[older]} getStarted={null} />
    )

    expect(await screen.findByText('Feed of 2')).toBeInTheDocument()
  })

  it('does not bring a deleted post back when the page renders again', async () => {
    // The offline shell gives a new context object on every render.
    const renderPage = () => (
      <MainPageTimeline
        host="activities.local"
        currentTime={FIXED_CURRENT_TIME}
        profile={profile}
        isMediaUploadEnabled={false}
        statuses={oneOwnPost}
        timelineContext={{ ancestorsById: {} }}
        getStarted={nothingDone}
      />
    )
    const oneOwnPost = [createStatus('own')]
    const { rerender } = render(renderPage())
    await findList()
    fireEvent.click(screen.getByRole('button', { name: 'Delete first' }))
    expect(screen.queryByText(/^Feed of/)).toBeNull()

    rerender(renderPage())

    expect(screen.queryByText(/^Feed of/)).toBeNull()
  })

  it('stays put through Refresh, without rendering the page again', async () => {
    const page = createDeferred<Awaited<ReturnType<typeof getTimeline>>>()
    vi.mocked(getTimeline).mockReturnValue(page.promise)
    renderTimeline()
    const list = await findList()

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }))
    await waitFor(() => expect(getTimeline).toHaveBeenCalledTimes(1))
    expect(queryList()).toBe(list)

    page.resolve({
      statuses: [othersPost],
      nextMaxStatusId: null,
      prevMinStatusId: othersPost.id
    } as Awaited<ReturnType<typeof getTimeline>>)
    // Somebody else's post ends the list.
    expect(await screen.findByText('Feed of 1')).toBeInTheDocument()
    expect(queryList()).toBeNull()
    expect(router.refresh).not.toHaveBeenCalled()
  })

  it('hides for good, moving focus to the feed below', async () => {
    vi.mocked(hideGetStarted).mockResolvedValue(true)
    const actorId = 'https://activities.local/users/hider'
    const { unmount } = renderTimeline([], nothingDone, actorId)
    await findList()

    fireEvent.click(screen.getByRole('button', { name: 'Hide this list' }))

    const title = await screen.findByText('Your timeline is empty')
    expect(queryList()).toBeNull()
    expect(document.activeElement).toContainElement(title)

    // Back mounts it with what the server said before.
    unmount()
    renderTimeline([], nothingDone, actorId)
    expect(screen.getByText('Your timeline is empty')).toBeInTheDocument()
    expect(queryList()).toBeNull()
  })
})
