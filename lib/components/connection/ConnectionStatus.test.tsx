/**
 * @vitest-environment jsdom
 * @vitest-size medium
 */
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import {
  getConnectionSnapshot,
  probeNow,
  resetConnectionForTesting
} from '@/lib/client/connection'
import { checkServerHealth } from '@/lib/client/health'
import type { SendQueueStatus } from '@/lib/components/drafts/DraftsProvider'

import {
  ConnectionAnnouncer,
  ConnectionStatusBar,
  ConnectionStatusHeaderStrip,
  ConnectionStatusStrip
} from './ConnectionStatus'
import { setSavedFeedUpdatedAt } from './headerSlot'

vi.mock('@/lib/client/health', () => ({ checkServerHealth: vi.fn() }))

let mockPathname: string | null = '/notifications'
vi.mock('next/navigation', () => ({ usePathname: () => mockPathname }))

let mockQueue: SendQueueStatus | null = null
vi.mock('@/lib/components/drafts/DraftsProvider', () => ({
  useSendQueueStatus: () => mockQueue
}))

const mockHealth = vi.mocked(checkServerHealth)

// The detail splits its timings and counts into monospace spans, so match the
// whole detail by its text content rather than one text node.
const isDetail =
  (text: string | RegExp) => (_content: string, element: Element | null) =>
    element?.hasAttribute('data-slot-detail') === true &&
    (typeof text === 'string'
      ? element.textContent === text
      : text.test(element.textContent ?? ''))
const getDetail = (text: string | RegExp) => screen.getByText(isDetail(text))
const getAllDetails = (text: string | RegExp) =>
  screen.getAllByText(isDetail(text))

describe('ConnectionAnnouncer', () => {
  beforeEach(() => {
    resetConnectionForTesting()
    mockHealth.mockReset()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  })

  afterEach(() => {
    cleanup()
    resetConnectionForTesting()
    vi.restoreAllMocks()
  })

  it('is always in the DOM as one polite, atomic live region, empty while online', () => {
    render(<ConnectionAnnouncer />)

    const region = screen.getByRole('status')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveAttribute('aria-atomic', 'true')
    expect(region).toHaveClass('sr-only')
    expect(region).toBeEmptyDOMElement()
  })

  it('holds only the title when the server cannot be reached, never the countdown', async () => {
    mockHealth.mockResolvedValue(false)
    render(<ConnectionAnnouncer />)

    await act(async () => {
      await probeNow()
    })

    expect(getConnectionSnapshot().nextProbeAt).not.toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(
      `Can't reach ${window.location.host}.`
    )
    expect(screen.getByRole('status').textContent).not.toMatch(/Trying again/)
  })

  it('says "You\'re offline." when the browser is offline, and empties again on recovery', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    mockHealth.mockRejectedValue(new TypeError('Failed to fetch'))
    render(<ConnectionAnnouncer />)

    await act(async () => {
      await probeNow()
    })
    expect(screen.getByRole('status')).toHaveTextContent("You're offline.")

    mockHealth.mockResolvedValue(true)
    await act(async () => {
      await probeNow()
    })
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })
})

describe('ConnectionStatusBar and ConnectionStatusStrip', () => {
  const host = window.location.host

  const goOffline = async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    mockHealth.mockRejectedValue(new TypeError('Failed to fetch'))
    await act(async () => {
      await probeNow()
    })
  }

  const goUnreachable = async () => {
    mockHealth.mockResolvedValue(false)
    await act(async () => {
      await probeNow()
    })
  }

  beforeEach(() => {
    resetConnectionForTesting()
    mockHealth.mockReset()
    mockPathname = '/notifications'
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    resetConnectionForTesting()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('render nothing while online', () => {
    const { container } = render(
      <>
        <ConnectionStatusBar />
        <ConnectionStatusStrip />
      </>
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('show "You\'re offline." with the WifiOff icon and no Retry', async () => {
    const { container } = render(
      <>
        <ConnectionStatusBar />
        <ConnectionStatusStrip />
      </>
    )
    await goOffline()

    expect(screen.getAllByText("You're offline.")).toHaveLength(2)
    expect(container.querySelectorAll('svg.lucide-wifi-off')).toHaveLength(2)
    expect(container.querySelector('svg.lucide-triangle-alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.queryByText('Showing posts kept offline')).toBeNull()
  })

  it('add "Showing posts kept offline" on Home only', async () => {
    mockPathname = '/'
    render(<ConnectionStatusBar />)
    await goOffline()

    expect(screen.getByText('Showing posts kept offline')).toBeInTheDocument()
  })

  it('show the host, a countdown and Retry with the AlertTriangle icon when unreachable', async () => {
    const { container } = render(
      <>
        <ConnectionStatusBar />
        <ConnectionStatusStrip />
      </>
    )
    await goUnreachable()

    expect(screen.getAllByText(`Can't reach ${host}.`)).toHaveLength(2)
    expect(getAllDetails(/Trying again in \d+ s/)).toHaveLength(2)
    expect(
      container.querySelectorAll('svg.lucide-triangle-alert')
    ).toHaveLength(2)
    expect(container.querySelector('svg.lucide-wifi-off')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(2)
  })

  it('Retry probes the server again', async () => {
    render(<ConnectionStatusBar />)
    await goUnreachable()
    mockHealth.mockClear()
    mockHealth.mockResolvedValue(true)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })

    expect(mockHealth).toHaveBeenCalledTimes(1)
    expect(getConnectionSnapshot().state).toBe('online')
  })

  it('keep the countdown out of the accessibility tree and tick it every second', async () => {
    vi.useFakeTimers()
    render(<ConnectionStatusBar />)
    await goUnreachable()

    const countdown = getDetail('Trying again in 5 s')
    expect(countdown).toHaveAttribute('aria-hidden', 'true')
    expect(countdown).toHaveClass('tabular-nums')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(getDetail('Trying again in 3 s')).toBeInTheDocument()
  })

  it('never add a second live region: only the announcer is a status or alert', async () => {
    render(
      <>
        <ConnectionAnnouncer />
        <ConnectionStatusBar />
        <ConnectionStatusStrip />
      </>
    )
    await goUnreachable()

    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(`Can't reach ${host}.`)
  })

  it('mark the bar desktop-only and the strip phone-only, with the hook for CSS', async () => {
    const { container } = render(
      <>
        <ConnectionStatusBar />
        <ConnectionStatusStrip />
      </>
    )
    await goUnreachable()

    expect(
      container.querySelector('[data-connection-fallback-strip]')
    ).toHaveClass('max-md:hidden', 'sticky', 'top-0', 'bg-info-surface')
    const strip = container.querySelector('[data-connection-strip]')
    expect(strip).toHaveClass('md:hidden', 'sticky', 'bg-info-surface')
  })

  it('publish the strip’s measured height while it shows, and drop it when it goes', async () => {
    let report: () => void = () => undefined
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          report = callback
        }
        observe() {}
        disconnect = disconnect
      }
    )
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      height: 76
    } as DOMRect)
    const root = document.documentElement
    render(<ConnectionStatusStrip />)
    await goUnreachable()

    act(() => report())
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('76px')

    mockHealth.mockResolvedValue(true)
    await act(async () => {
      await probeNow()
    })
    expect(document.querySelector('[data-connection-strip]')).toBeNull()
    expect(disconnect).toHaveBeenCalled()
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('')
  })

  it('leave the height to the stylesheet while the strip is hidden (zero height)', async () => {
    let report: () => void = () => undefined
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          report = callback
        }
        observe() {}
        disconnect() {}
      }
    )
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 76 } as DOMRect)
    const root = document.documentElement
    render(<ConnectionStatusStrip />)
    await goUnreachable()
    act(() => report())
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('76px')

    // Resized to a desktop width: `md:hidden` collapses it to zero.
    rect.mockReturnValue({ height: 0 } as DOMRect)
    act(() => report())

    expect(root.style.getPropertyValue('--status-strip-h')).toBe('')
  })
})

describe('ConnectionStatusHeaderStrip', () => {
  const goOffline = async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    mockHealth.mockRejectedValue(new TypeError('Failed to fetch'))
    await act(async () => {
      await probeNow()
    })
  }

  beforeEach(() => {
    resetConnectionForTesting()
    mockHealth.mockReset()
    mockPathname = '/notifications'
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    setSavedFeedUpdatedAt(null)
    resetConnectionForTesting()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('takes over from the layout card while a header carries it, and gives it back when the header goes', async () => {
    const { container, rerender } = render(
      <>
        <ConnectionStatusBar />
        <ConnectionStatusHeaderStrip />
      </>
    )
    await goOffline()

    expect(screen.getAllByText("You're offline.")).toHaveLength(1)
    expect(
      container.querySelector('[data-connection-fallback-strip]')
    ).toBeNull()
    const strip = container.querySelector('[data-connection-header-strip]')
    expect(strip).toHaveClass('max-md:hidden', 'border-t', 'bg-info-surface')
    // Purely visual: the announcer is the one live region.
    expect(screen.queryByRole('status')).toBeNull()

    rerender(<ConnectionStatusBar />)
    expect(
      container.querySelector('[data-connection-fallback-strip]')
    ).not.toBeNull()
  })

  it("puts the saved posts' age on the same line on Home", async () => {
    mockPathname = '/'
    setSavedFeedUpdatedAt(Date.now() - 5 * 60 * 1000)
    render(<ConnectionStatusHeaderStrip />)
    await goOffline()

    expect(
      getDetail('Showing posts kept offline · updated 5m ago')
    ).toBeInTheDocument()
  })

  it("follows the countdown with the saved posts' age on Home when the server cannot be reached", async () => {
    vi.useFakeTimers()
    mockPathname = '/'
    setSavedFeedUpdatedAt(Date.now() - 5 * 60 * 1000)
    render(<ConnectionStatusHeaderStrip />)
    mockHealth.mockResolvedValue(false)
    await act(async () => {
      await probeNow()
    })

    expect(
      getDetail('Trying again in 5 s · updated 5m ago')
    ).toBeInTheDocument()
  })

  it('sets the numbers in monospace and the words around them in the text face', async () => {
    mockPathname = '/'
    setSavedFeedUpdatedAt(Date.now() - 5 * 60 * 1000)
    render(<ConnectionStatusHeaderStrip />)
    await goOffline()

    const detail = getDetail('Showing posts kept offline · updated 5m ago')
    expect(detail).not.toHaveClass('font-mono')
    expect(
      Array.from(
        detail.querySelectorAll('.font-mono'),
        (span) => span.textContent
      )
    ).toEqual(['5m'])
  })

  it('offers Retry when the server cannot be reached', async () => {
    render(<ConnectionStatusHeaderStrip />)
    mockHealth.mockResolvedValue(false)
    await act(async () => {
      await probeNow()
    })

    expect(
      screen.getByText(`Can't reach ${window.location.host}.`)
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('never lets the hidden strip wipe the height the visible one wrote', async () => {
    const reports: Array<() => void> = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          reports.push(callback)
        }
        observe() {}
        disconnect() {}
      }
    )
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        // Desktop width: the phone strip is `md:hidden`.
        const height = this.hasAttribute('data-connection-header-strip')
          ? 44
          : 0
        return { height } as DOMRect
      }
    )
    const root = document.documentElement
    render(
      <>
        <ConnectionStatusStrip />
        <ConnectionStatusHeaderStrip />
      </>
    )
    await goOffline()

    // In both orders: the hidden strip reporting last must not wipe it.
    act(() => reports.forEach((report) => report()))
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('44px')
    act(() => [...reports].reverse().forEach((report) => report()))
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('44px')
  })

  it('leaves the height to the incoming strip when the outgoing one, at the same height, goes', async () => {
    const reports: Array<() => void> = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          reports.push(callback)
        }
        observe() {}
        disconnect() {}
      }
    )
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      height: 45
    } as DOMRect)
    const root = document.documentElement
    // A navigation: the outgoing page's header strip and the incoming one's
    // share the document for a moment, both 45px high.
    const outgoing = render(<ConnectionStatusHeaderStrip />)
    await goOffline()
    act(() => reports.forEach((report) => report()))
    const incoming = render(<ConnectionStatusHeaderStrip />)
    act(() => reports.at(-1)?.())
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('45px')

    outgoing.unmount()
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('45px')
    incoming.unmount()
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('')
  })

  it('has the fallback strip publish its height too, and drop it when it goes', async () => {
    const reports: Array<() => void> = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          reports.push(callback)
        }
        observe() {}
        disconnect() {}
      }
    )
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        const height = this.hasAttribute('data-connection-fallback-strip')
          ? 45
          : 0
        return { height } as DOMRect
      }
    )
    const root = document.documentElement
    const { unmount } = render(<ConnectionStatusBar />)
    await goOffline()

    act(() => reports.forEach((report) => report()))
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('45px')
    unmount()
    expect(root.style.getPropertyValue('--status-strip-h')).toBe('')
  })

  it("keeps the saved posts' age current, every 30 seconds", async () => {
    vi.useFakeTimers()
    mockPathname = '/'
    // 31 s short of five minutes: one 30 s tick crosses it, a 60 s one would not.
    setSavedFeedUpdatedAt(Date.now() - (4 * 60 + 31) * 1000)
    render(<ConnectionStatusHeaderStrip />)
    await goOffline()
    expect(
      getDetail('Showing posts kept offline · updated 4m ago')
    ).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(
      getDetail('Showing posts kept offline · updated 5m ago')
    ).toBeInTheDocument()
  })

  it('re-reads the clock when the strip appears after the tab sat online', async () => {
    vi.useFakeTimers()
    mockPathname = '/'
    render(<ConnectionStatusHeaderStrip />)
    // An hour online with nothing ticking, then the saved posts and the drop.
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)
    setSavedFeedUpdatedAt(Date.now() - 5 * 60 * 1000)
    await goOffline()

    expect(
      getDetail('Showing posts kept offline · updated 5m ago')
    ).toBeInTheDocument()
  })

  it("adds the age in the installed app's /app launch shell, which shows the same feed", async () => {
    mockPathname = '/app'
    setSavedFeedUpdatedAt(Date.now() - 5 * 60 * 1000)
    render(<ConnectionStatusHeaderStrip />)
    await goOffline()

    expect(
      getDetail('Showing posts kept offline · updated 5m ago')
    ).toBeInTheDocument()
  })

  it('says what is showing when the server is unreachable with no countdown (a hidden tab)', async () => {
    mockPathname = '/'
    setSavedFeedUpdatedAt(Date.now() - 5 * 60 * 1000)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    render(<ConnectionStatusHeaderStrip />)
    mockHealth.mockResolvedValue(false)
    await act(async () => {
      await probeNow()
    })

    expect(
      getDetail('Showing posts kept offline · updated 5m ago')
    ).toBeInTheDocument()
  })
})

describe('the send queue in the status slot', () => {
  const pause = vi.fn()
  const setQueue = (patch: Partial<SendQueueStatus>) => {
    mockQueue = {
      phase: 'idle',
      index: 0,
      total: 0,
      sent: 0,
      needsReview: 0,
      failed: 0,
      paused: 0,
      pause,
      pauseFailed: false,
      drainFailed: false,
      retry: vi.fn(),
      ...patch
    }
  }

  beforeEach(() => {
    resetConnectionForTesting()
    mockHealth.mockReset()
    pause.mockReset().mockResolvedValue(undefined)
    mockPathname = '/notifications'
    mockQueue = null
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  })

  afterEach(() => {
    cleanup()
    mockQueue = null
    resetConnectionForTesting()
    vi.restoreAllMocks()
  })

  it('shows "Back online", the count, Pause and Review while sending, with a spinner that respects reduced motion', () => {
    setQueue({ phase: 'sending', index: 2, total: 5 })
    const { container } = render(<ConnectionStatusBar />)

    expect(screen.getByText('Back online')).toBeInTheDocument()
    const detail = getDetail('Sending 2 of 5 posts')
    expect(detail).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Review' })).toHaveAttribute(
      'href',
      '/drafts'
    )
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(container.querySelector('svg.lucide-loader-circle')).toHaveClass(
      'motion-safe:animate-spin'
    )
  })

  it('Pause calls the queue’s pause', async () => {
    setQueue({ phase: 'sending', index: 1, total: 2 })
    render(<ConnectionStatusBar />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    })

    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('says a failed Pause in the bar, the strip and the announcer, and keeps Pause to retry', () => {
    setQueue({ phase: 'sending', index: 1, total: 2, pauseFailed: true })
    render(
      <>
        <ConnectionAnnouncer />
        <ConnectionStatusBar />
        <ConnectionStatusStrip />
      </>
    )

    expect(screen.getByRole('status')).toHaveTextContent(
      "Couldn't pause sending."
    )
    expect(screen.getAllByText("Couldn't pause sending.")).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'Pause' })).toHaveLength(2)
    // Drawn as a failure: error tone, and no spinner implying progress.
    expect(
      document.querySelector('[data-connection-fallback-strip]')
    ).toHaveClass('bg-destructive-surface')
    expect(document.querySelector('[data-connection-strip]')).toHaveClass(
      'bg-destructive-surface'
    )
    expect(document.querySelector('svg.lucide-loader-circle')).toBeNull()
  })

  it('shows the result with a View link, and not Pause', () => {
    setQueue({ phase: 'result', sent: 2, needsReview: 1 })
    const { container } = render(<ConnectionStatusBar />)

    expect(
      screen.getByText('2 posts sent · 1 needs review')
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View' })).toHaveAttribute(
      'href',
      '/drafts'
    )
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
    expect(container.querySelector('svg.lucide-list-checks')).not.toBeNull()
  })

  it('renders nothing for an idle queue while online, and an all-zero result', () => {
    setQueue({ phase: 'idle' })
    const { container, rerender } = render(<ConnectionStatusBar />)
    expect(container).toBeEmptyDOMElement()

    setQueue({ phase: 'result' })
    rerender(<ConnectionStatusBar />)
    expect(container).toBeEmptyDOMElement()
  })

  it('takes precedence over "You\'re offline."', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    mockHealth.mockRejectedValue(new TypeError('Failed to fetch'))
    setQueue({ phase: 'sending', index: 1, total: 1 })
    render(<ConnectionStatusBar />)
    await act(async () => {
      await probeNow()
    })

    expect(screen.getByText('Back online')).toBeInTheDocument()
    expect(screen.queryByText("You're offline.")).toBeNull()
  })

  it('shows the same actions in the phone strip', () => {
    setQueue({ phase: 'sending', index: 1, total: 3 })
    render(<ConnectionStatusStrip />)

    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Review' })).toBeInTheDocument()
    expect(getDetail('Sending 1 of 3 posts')).toHaveAttribute(
      'aria-hidden',
      'true'
    )
  })

  it('announces the title only, and the same title on every index', async () => {
    setQueue({ phase: 'sending', index: 1, total: 3 })
    const { rerender } = render(<ConnectionAnnouncer />)
    const region = screen.getByRole('status')
    expect(region).toHaveTextContent('Back online')
    expect(region.textContent).not.toMatch(/Sending/)

    setQueue({ phase: 'sending', index: 2, total: 3 })
    rerender(<ConnectionAnnouncer />)
    expect(region.textContent).toBe('Back online')

    setQueue({ phase: 'result', sent: 3 })
    rerender(<ConnectionAnnouncer />)
    expect(region).toHaveTextContent('3 posts sent')
  })

  it('adds no live region of its own', () => {
    setQueue({ phase: 'sending', index: 1, total: 3 })
    render(
      <>
        <ConnectionAnnouncer />
        <ConnectionStatusBar />
        <ConnectionStatusStrip />
      </>
    )

    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
