/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { getTimeline } from '@/lib/client'
import type { Status } from '@/lib/types/domain/status'

import { MainPageTimeline } from './MainPageTimeline'
import {
  FIXED_CURRENT_TIME,
  createStatus,
  installIntersectionObserver,
  profile,
  resetIntersectionObserver
} from './MainPageTimeline.testUtils'

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn()
  })
}))

vi.mock('@/lib/client', () => ({
  getTimeline: vi.fn()
}))

vi.mock('@/lib/components/announcements/useAnnouncements', () => ({
  useAnnouncements: () => ({ hasAnnouncements: true })
}))

vi.mock('@/lib/components/announcements/AnnouncementBanner', async () => {
  const utils = await import('./MainPageTimeline.testUtils')
  return {
    AnnouncementIconButton: utils.MockAnnouncementIcon
  }
})

vi.mock('@/lib/components/post-box/post-box', () => ({
  PostBox: () => null
}))

vi.mock('@/lib/components/posts/timeline-feed', () => ({
  TimelineFeed: ({ statuses }: { statuses: Status[] }) => (
    <p>{`${statuses.length} posts`}</p>
  )
}))

vi.mock('@/lib/components/scroll-to-top-button', () => ({
  ScrollToTopButton: () => null
}))

describe('MainPageTimeline empty feed', () => {
  beforeAll(() => {
    installIntersectionObserver()
  })

  beforeEach(() => {
    resetIntersectionObserver()
    vi.mocked(getTimeline).mockReset()
  })

  it('says the timeline is empty and points to Explore to find people to follow', () => {
    render(
      <MainPageTimeline
        host="activities.local"
        currentTime={FIXED_CURRENT_TIME}
        profile={profile}
        isMediaUploadEnabled={false}
        statuses={[]}
        initialNextMaxStatusId={null}
      />
    )

    expect(
      screen.getByRole('heading', { name: 'Your timeline is empty' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Find people to follow' })
    ).toHaveAttribute('href', '/explore?tab=people')
  })

  it('tells someone who already follows people that posts are on their way', () => {
    render(
      <MainPageTimeline
        host="activities.local"
        currentTime={FIXED_CURRENT_TIME}
        profile={{ ...profile, followingCount: 2 }}
        isMediaUploadEnabled={false}
        statuses={[]}
        initialNextMaxStatusId={null}
      />
    )

    expect(
      screen.getByText('New posts from the people you follow show up here.')
    ).toBeInTheDocument()
    expect(screen.queryByText(/Follow some people/)).not.toBeInTheDocument()
  })

  it('draws the given empty state in place of the default one, also after a failed load', async () => {
    vi.mocked(getTimeline).mockRejectedValueOnce(new TypeError('offline'))

    render(
      <MainPageTimeline
        host="activities.local"
        currentTime={FIXED_CURRENT_TIME}
        profile={profile}
        isMediaUploadEnabled={false}
        statuses={[]}
        initialNextMaxStatusId={null}
        refreshOnMount
        emptyState={<p>Bluesky posts not kept offline</p>}
      />
    )

    expect(await screen.findByText('Failed to load posts')).toBeInTheDocument()
    const panel = screen.getByText('Bluesky posts not kept offline')
    // An inset panel keeps the normal gap; only a full-bleed feed is pulled up.
    expect(panel.closest('section')).not.toHaveClass('max-md:-mt-6')
    expect(
      screen.queryByRole('heading', { name: 'Your timeline is empty' })
    ).not.toBeInTheDocument()
  })

  // Last: a loaded feed is kept offline for the rest of the file.
  it('loads the first posts when the server finds some for an empty feed', async () => {
    const first = createStatus('first')
    vi.mocked(getTimeline).mockResolvedValue({
      statuses: [first],
      nextMaxStatusId: null,
      prevMinStatusId: first.id
    } as Awaited<ReturnType<typeof getTimeline>>)
    const props = {
      host: 'activities.local',
      currentTime: FIXED_CURRENT_TIME,
      profile,
      isMediaUploadEnabled: false
    }
    const { rerender } = render(<MainPageTimeline {...props} statuses={[]} />)
    expect(getTimeline).not.toHaveBeenCalled()

    rerender(<MainPageTimeline {...props} statuses={[first]} />)

    expect(await screen.findByText('1 posts')).toBeInTheDocument()
    expect(getTimeline).toHaveBeenCalledTimes(1)
  })
})
