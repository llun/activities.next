/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import type { GetStartedProgress } from './getStartedProgress'

const mockHideGetStarted = vi.fn()
const router = { refresh: vi.fn() }

vi.mock('@/lib/client', () => ({
  hideGetStarted: () => mockHideGetStarted()
}))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

const nothingDone: GetStartedProgress = {
  isEmailConfirmed: true,
  isFollowing: false,
  hasProfile: false,
  hasPosted: false
}

describe('GetStarted', () => {
  // The module remembers the list for the life of the tab.
  const loadGetStarted = async () => (await import('./GetStarted')).GetStarted

  beforeEach(() => {
    vi.resetModules()
    mockHideGetStarted.mockReset()
    router.refresh.mockReset()
  })

  afterEach(() => {
    cleanup()
  })

  it('lists the steps under a heading, with the finished ones ticked', async () => {
    const GetStarted = await loadGetStarted()
    render(<GetStarted actorId="actor-1" progress={nothingDone} />)

    const region = screen.getByRole('region', { name: 'Get started' })
    expect(
      within(region).getByRole('heading', { level: 2, name: 'Get started' })
    ).toBeInTheDocument()
    expect(within(region).getAllByRole('listitem')).toHaveLength(4)
    expect(
      within(region)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent)
    ).toEqual([
      'Confirm your email (done)',
      'Follow a few people',
      'Add a photo and a few words about you',
      'Write your first post'
    ])
    expect(screen.getByRole('link', { name: 'Find people' })).toHaveAttribute(
      'href',
      '/explore?tab=people'
    )
    expect(screen.getByRole('link', { name: 'Search' })).toHaveAttribute(
      'href',
      '/search?type=accounts'
    )
    expect(screen.getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'href',
      '/settings/profile'
    )
    expect(screen.getByText(/@mira@social\.example/)).toBeInTheDocument()
  })

  it('leaves the email step out where addresses are not confirmed', async () => {
    const GetStarted = await loadGetStarted()
    const { isEmailConfirmed: _omitted, ...progress } = nothingDone
    render(<GetStarted actorId="actor-1" progress={progress} />)

    expect(screen.queryByText(/Confirm your email/)).toBeNull()
  })

  it('says what to expect after following someone, without the button', async () => {
    const GetStarted = await loadGetStarted()
    render(
      <GetStarted
        actorId="actor-1"
        progress={{ ...nothingDone, isFollowing: true }}
      />
    )

    expect(
      screen.getByText('Their new posts show up here.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Find people' })).toBeNull()
  })

  it('hides for good, moving focus to the panel that replaces it', async () => {
    mockHideGetStarted.mockResolvedValue(true)
    const GetStarted = await loadGetStarted()
    const { unmount } = render(
      <GetStarted actorId="actor-1" progress={nothingDone} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Hide this list' }))

    const title = await screen.findByRole('heading', {
      name: 'Your timeline is empty'
    })
    expect(screen.queryByText('Get started')).toBeNull()
    expect(document.activeElement).toContainElement(title)

    // Back mounts it with what the server said before.
    unmount()
    render(<GetStarted actorId="actor-1" progress={nothingDone} />)
    expect(screen.queryByText('Get started')).toBeNull()
  })

  it('stays and says so when hiding fails', async () => {
    mockHideGetStarted.mockRejectedValue(new TypeError('offline'))
    const GetStarted = await loadGetStarted()
    render(<GetStarted actorId="actor-1" progress={nothingDone} />)

    fireEvent.click(screen.getByRole('button', { name: 'Hide this list' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't hide this list"
    )
    expect(
      screen.getByRole('heading', { name: 'Get started' })
    ).toBeInTheDocument()
  })

  it('asks the server again on a return, not on the first visit', async () => {
    const GetStarted = await loadGetStarted()
    const { unmount } = render(
      <GetStarted actorId="actor-1" progress={nothingDone} />
    )
    expect(router.refresh).not.toHaveBeenCalled()

    unmount()
    render(<GetStarted actorId="actor-1" progress={nothingDone} />)
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1))
  })
})
