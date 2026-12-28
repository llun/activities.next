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
const onHidden = vi.fn()
let mockConnectionState = 'online'
const router = { refresh: vi.fn() }

vi.mock('@/lib/client', () => ({
  hideGetStarted: () => mockHideGetStarted()
}))
vi.mock('@/lib/client/connection', () => ({
  getConnectionSnapshot: () => ({ state: mockConnectionState })
}))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

const nothingDone: GetStartedProgress = {
  isEmailConfirmed: true,
  isFollowing: false,
  hasProfile: false,
  hasPosted: false
}

describe('GetStarted', () => {
  // The module remembers a return for the life of the tab.
  const loadGetStarted = async () => (await import('./GetStarted')).GetStarted

  beforeEach(() => {
    vi.resetModules()
    mockHideGetStarted.mockReset()
    router.refresh.mockReset()
    onHidden.mockReset()
    mockConnectionState = 'online'
  })

  afterEach(() => {
    cleanup()
  })

  it('lists the steps under a heading, with the finished ones ticked', async () => {
    const GetStarted = await loadGetStarted()
    render(<GetStarted onHidden={onHidden} progress={nothingDone} />)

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
    render(<GetStarted onHidden={onHidden} progress={progress} />)

    expect(screen.queryByText(/Confirm your email/)).toBeNull()
  })

  it('says what to expect after following someone, without the button', async () => {
    const GetStarted = await loadGetStarted()
    render(
      <GetStarted
        onHidden={onHidden}
        progress={{ ...nothingDone, isFollowing: true }}
      />
    )

    expect(
      screen.getByText('Their new posts show up here.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Find people' })).toBeNull()
  })

  it('reports a saved Hide', async () => {
    mockHideGetStarted.mockResolvedValue(true)
    const GetStarted = await loadGetStarted()
    render(<GetStarted onHidden={onHidden} progress={nothingDone} />)

    fireEvent.click(screen.getByRole('button', { name: 'Hide this list' }))

    await waitFor(() => expect(onHidden).toHaveBeenCalledTimes(1))
  })

  it('stays and says so when hiding fails', async () => {
    mockHideGetStarted.mockRejectedValue(new TypeError('offline'))
    const GetStarted = await loadGetStarted()
    render(<GetStarted onHidden={onHidden} progress={nothingDone} />)

    fireEvent.click(screen.getByRole('button', { name: 'Hide this list' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't hide this list"
    )
    expect(onHidden).not.toHaveBeenCalled()
  })

  describe('coming back to the page', () => {
    const leaveAndComeBack = async (comeBack: () => void) => {
      const GetStarted = await loadGetStarted()
      const { unmount } = render(
        <GetStarted onHidden={onHidden} progress={nothingDone} />
      )
      expect(router.refresh).not.toHaveBeenCalled()
      unmount()
      comeBack()
      render(<GetStarted onHidden={onHidden} progress={nothingDone} />)
    }
    const popTo = (path: string) => {
      window.history.replaceState(null, '', path)
      fireEvent.popState(window)
    }

    afterEach(() => {
      window.history.replaceState(null, '', '/')
    })

    it('asks the server again after Back', async () => {
      await leaveAndComeBack(() => popTo('/'))
      expect(router.refresh).toHaveBeenCalledTimes(1)
    })

    it('does so when the router, which listens first, draws the page', async () => {
      const GetStarted = await loadGetStarted()
      const page = <GetStarted onHidden={onHidden} progress={nothingDone} />
      const draw = () => void render(page)
      window.addEventListener('popstate', draw, { once: true })
      render(page).unmount()

      window.dispatchEvent(new PopStateEvent('popstate'))

      expect(router.refresh).toHaveBeenCalledTimes(1)
    })

    it('does not after a link, which fetched the page anew', async () => {
      await leaveAndComeBack(() => popTo('/explore'))
      expect(router.refresh).not.toHaveBeenCalled()
    })

    it('does not while offline', async () => {
      mockConnectionState = 'offline'
      await leaveAndComeBack(() => popTo('/'))
      expect(router.refresh).not.toHaveBeenCalled()
    })
  })
})
