/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { ActorTimelines } from './ActorTimelines'
import {
  FIXED_CURRENT_TIME,
  createStatus,
  currentActorProfile,
  sampleAttachment
} from './ActorTimelines.testUtils'

// The App Router's `next/dynamic` (React.lazy based), which rethrows a failed
// import as a render error; vitest otherwise resolves the Pages Router one.
vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))

vi.mock('@/lib/client', () => ({
  getActorStatuses: vi.fn()
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('./ActorTimelines.testUtils')).MockPosts
}))

vi.mock('./ActorMediaGallery', () => ({
  get ActorMediaGallery(): never {
    throw new Error('Loading chunk failed')
  }
}))

vi.mock('./ProfileGalleryTab', () => ({
  get ProfileGalleryTab(): never {
    throw new Error('Loading chunk failed')
  }
}))

vi.mock('./ProfileNetworkMenu', () => ({
  get ProfileNetworkMenu(): never {
    throw new Error('Loading chunk failed')
  }
}))

describe('ActorTimelines when a gallery chunk fails to load', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows an inline message instead of throwing to the route error page', async () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://mastodon.social/users/someone"
        statuses={[createStatus('status-1')]}
        attachments={[sampleAttachment]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        isMediaOnly
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    expect(await screen.findByText("Couldn't load")).toBeInTheDocument()
  })
})

describe('ActorTimelines when the network menu chunk fails to load', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('says so above the tabs and keeps the tabs and the feed', async () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://example.com/users/maya"
        statuses={[createStatus('status-1')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
        network="all"
        profilePath="/@maya@example.com"
      />
    )

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Couldn't load")
    const tabs = screen.getByRole('radiogroup', { name: 'Profile sections' })
    // The alert takes a line of its own, before the tabs, in a row that wraps.
    expect(alert).toHaveClass('order-first', 'basis-full')
    expect(alert.parentElement).toBe(tabs.parentElement)
    expect(tabs.parentElement).toHaveClass('has-data-[slot=alert]:flex-wrap')
    expect(screen.getByRole('radio', { name: 'Posts' })).toBeChecked()
    expect(screen.getByText('status-1')).toBeInTheDocument()
  })
})
