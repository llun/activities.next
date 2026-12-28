/**
 * @vitest-environment jsdom
 * @vitest-size medium
 */
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Mock } from 'vitest'

import type { startUnreadCountPoller } from '@/lib/client/unreadCountPoller'

import { MobileNav } from './mobile-nav'
import { MobileNavigationProvider } from './mobile-navigation-context'
import { MobileNavigationTrigger } from './mobile-navigation-trigger'
import { NavPreferencesProvider } from './nav-preferences-context'
import { Sidebar } from './sidebar'
import { UnreadCountProvider } from './unread-count-context'

vi.mock('next/navigation', () => ({
  usePathname: () => '/feeds',
  useRouter: () => ({ refresh: vi.fn() })
}))

const stop = vi.fn()
const poller = vi.hoisted(() => ({ start: vi.fn(), failsToLoad: false }))
vi.mock('@/lib/client/unreadCountPoller', () => ({
  // Reading the export throws, as a chunk that did not load does.
  get startUnreadCountPoller() {
    if (poller.failsToLoad) throw new Error('Loading chunk failed')
    return poller.start
  }
}))
const mockStart = poller.start as Mock<typeof startUnreadCountPoller>

const mockOnConnectionRestored = vi.hoisted(() => vi.fn())
const stopWaiting = vi.fn()
vi.mock('@/lib/client/connection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client/connection')>()),
  onConnectionRestored: mockOnConnectionRestored
}))

const alice = 'https://llun.test/users/alice'
const bob = 'https://llun.test/users/bob'

// The signed-in shell as a server render leaves it.
const shell = (count: number, renderedAt: number, actorId = alice) => (
  <NavPreferencesProvider>
    <MobileNavigationProvider>
      <MobileNavigationTrigger data-testid="menu" />
      <UnreadCountProvider
        actorId={actorId}
        count={count}
        renderedAt={renderedAt}
      >
        <Sidebar unreadCount={count} />
        <MobileNav unreadCount={count} />
      </UnreadCountProvider>
    </MobileNavigationProvider>
  </NavPreferencesProvider>
)

const renderShell = async (count: number) => {
  const view = render(shell(count, 1))
  await act(async () => {})
  return {
    ...view,
    show: async (...next: Parameters<typeof shell>) => {
      view.rerender(shell(...next))
      await act(async () => {})
    }
  }
}

// Every count shown: the sidebar's badge and the rail's, and the drawer's.
const shownCounts = () =>
  screen
    .getAllByRole('link', { name: /Notifications/, hidden: true })
    .map((link) => link.textContent?.match(/^(?:Notifications)?(\d+)/)?.[1])

const answer = (count: number, call = mockStart.mock.calls.length - 1) =>
  act(() => mockStart.mock.calls[call][0].onCount(count))

describe('UnreadCountProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    poller.failsToLoad = false
    mockStart.mockReturnValue(stop)
    mockOnConnectionRestored.mockReturnValue(stopWaiting)
  })
  afterEach(() => cleanup())

  it('updates the sidebar, the tablet rail and the phone drawer from one poller', async () => {
    await renderShell(2)
    expect(shownCounts()).toEqual(['2', '2'])

    answer(4)
    expect(shownCounts()).toEqual(['4', '4'])
    expect(
      screen.getByRole('link', { name: 'Notifications (4 unread)' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('menu'))
    expect(shownCounts()).toEqual(['4', '4', '4'])
    answer(0)
    expect(shownCounts()).toEqual([undefined, undefined, undefined])
    expect(mockStart).toHaveBeenCalledTimes(1)
  })

  it('lets a newer server render win, even when its count equals the last one', async () => {
    // The page came with 5, two more arrived, and the reader read those two.
    const { show } = await renderShell(5)
    answer(7)
    expect(shownCounts()).toEqual(['7', '7'])

    await show(5, 2)
    expect(shownCounts()).toEqual(['5', '5'])
    expect(stop).toHaveBeenCalledTimes(1)

    // An answer asked for before that render cannot raise it again.
    answer(7, 0)
    expect(shownCounts()).toEqual(['5', '5'])
    answer(6)
    expect(shownCounts()).toEqual(['6', '6'])
  })

  it('never shows one profile the count of another', async () => {
    const { show } = await renderShell(2)
    answer(9)

    await show(1, 1, bob)
    expect(shownCounts()).toEqual(['1', '1'])
    expect(mockStart).toHaveBeenLastCalledWith(
      expect.objectContaining({ actorId: bob })
    )
  })

  it('loads the poller again once the connection is back when its chunk failed', async () => {
    poller.failsToLoad = true
    await renderShell(2)
    expect(mockStart).not.toHaveBeenCalled()
    expect(shownCounts()).toEqual(['2', '2'])

    poller.failsToLoad = false
    await act(async () => mockOnConnectionRestored.mock.calls[0][0]())

    expect(stopWaiting).toHaveBeenCalledTimes(1)
    expect(mockStart).toHaveBeenCalledTimes(1)
    answer(3)
    expect(shownCounts()).toEqual(['3', '3'])
  })

  it('stops when the page goes away', async () => {
    const { unmount } = await renderShell(2)
    unmount()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
