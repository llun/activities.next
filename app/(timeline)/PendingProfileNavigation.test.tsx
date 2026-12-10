/**
 * @vitest-environment jsdom
 * @vitest-size medium
 */
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, useRef } from 'react'

import { createMockNote } from '@/lib/components/posts/__fixtures__/timeline-context'
import { StatusDetailLink } from '@/lib/components/posts/status-detail-link'
import { useOpenStatusPath } from '@/lib/components/posts/useOpenStatusPath'
import { getStatusDetailPathClient } from '@/lib/utils/getStatusDetailPathClient'

import {
  OPENING_ROW_ATTRIBUTE,
  PENDING_NAVIGATION_TIMEOUT_MS,
  PENDING_STATUS_DELAY_MS,
  PendingProfileNavigationProvider,
  PendingProfileOverlay
} from './PendingProfileNavigation'

const mockPathname = vi.fn(() => '/')
const mockPush = vi.fn()
vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname(),
  useRouter: () => ({ push: mockPush })
}))

// Stands in for a profile link: like `next/link`, it takes over the click.
const Page = ({ stopPropagation = false }: { stopPropagation?: boolean }) => (
  <PendingProfileNavigationProvider>
    <a
      href="/@alice@example.com"
      onClick={(event) => {
        event.preventDefault()
        if (stopPropagation) event.stopPropagation()
      }}
    >
      Alice
    </a>
    <a href="/notifications" onClick={(event) => event.preventDefault()}>
      Notifications
    </a>
    <PendingProfileOverlay variant="signed-in" />
  </PendingProfileNavigationProvider>
)

const overlay = () => screen.queryByTestId('pending-profile-overlay')

describe('PendingProfileNavigation', () => {
  beforeEach(() => {
    mockPathname.mockReturnValue('/')
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders nothing until a profile link is clicked', () => {
    render(<Page />)

    expect(overlay()).toBeNull()
  })

  it('shows the profile skeleton as soon as a profile link is clicked', () => {
    render(<Page />)

    fireEvent.click(screen.getByText('Alice'))

    expect(overlay()).toBeInTheDocument()
    expect(screen.getByText('Loading profile')).toHaveAttribute(
      'role',
      'status'
    )
  })

  it('shows the skeleton even when the link stops the click propagating', () => {
    render(<Page stopPropagation />)

    fireEvent.click(screen.getByText('Alice'))

    expect(overlay()).toBeInTheDocument()
  })

  it('ignores links to other routes', () => {
    render(<Page />)

    fireEvent.click(screen.getByText('Notifications'))

    expect(overlay()).toBeNull()
  })

  it('ignores a click that opens the profile in a new tab', () => {
    render(<Page />)

    fireEvent.click(screen.getByText('Alice'), { metaKey: true })

    expect(overlay()).toBeNull()
  })

  it('hands over to the destination once the pathname changes', () => {
    const { rerender } = render(<Page />)
    fireEvent.click(screen.getByText('Alice'))

    mockPathname.mockReturnValue('/@alice@example.com')
    rerender(<Page />)

    expect(overlay()).toBeNull()
  })

  it('does not come back when Back returns to the page it was clicked on', () => {
    const { rerender } = render(<Page />)
    fireEvent.click(screen.getByText('Alice'))
    mockPathname.mockReturnValue('/@alice@example.com')
    rerender(<Page />)

    mockPathname.mockReturnValue('/')
    rerender(<Page />)

    expect(overlay()).toBeNull()
  })

  it('uncovers the page when the navigation never commits', () => {
    vi.useFakeTimers()
    render(<Page />)
    fireEvent.click(screen.getByText('Alice'))

    act(() => {
      vi.advanceTimersByTime(PENDING_NAVIGATION_TIMEOUT_MS)
    })

    expect(overlay()).toBeNull()
  })

  it('clears when the page is restored from the back/forward cache', () => {
    render(<Page />)
    fireEvent.click(screen.getByText('Alice'))

    act(() => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true })
      )
    })

    expect(overlay()).toBeNull()
  })

  it('renders nothing outside the provider', () => {
    render(<PendingProfileOverlay variant="public" />)

    expect(overlay()).toBeNull()
  })
})

const OpenButton = () => {
  const open = useOpenStatusPath()
  return <button onClick={() => open('/@alice@example.com/abc')}>Open</button>
}

const StatusPage = () => (
  <PendingProfileNavigationProvider>
    <article data-testid="row" data-open-row="">
      <OpenButton />
      <a
        href="/@alice@example.com/def"
        onClick={(event) => event.preventDefault()}
      >
        Activity link
      </a>
      <a
        href="/@alice@example.com/followers"
        onClick={(event) => event.preventDefault()}
      >
        Followers
      </a>
    </article>
    <a href="/@bob@example.com" onClick={(event) => event.preventDefault()}>
      Bob
    </a>
    <a href="/notifications" onClick={(event) => event.preventDefault()}>
      Notifications
    </a>
    <PendingProfileOverlay variant="signed-in" />
  </PendingProfileNavigationProvider>
)

const statusOverlay = () => screen.queryByTestId('pending-status-progress')

describe('pending status navigation', () => {
  beforeEach(() => {
    mockPathname.mockReturnValue('/')
    mockPush.mockClear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('pushes the path and holds the progress bar back for the delay', () => {
    render(<StatusPage />)
    // The live region is on the page before anything opens, so a screen
    // reader hears the text change instead of a region appearing.
    expect(screen.getByRole('status')).toHaveTextContent('')

    fireEvent.click(screen.getByText('Open'))
    expect(mockPush).toHaveBeenCalledWith('/@alice@example.com/abc')
    expect(statusOverlay()).toBeNull()

    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS - 1)
    })
    expect(statusOverlay()).toBeNull()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(statusOverlay()).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Opening post' })
    ).toBeInTheDocument()
    // Announced once; a progress bar, never a skeleton over the page.
    expect(screen.getByRole('status')).toHaveTextContent('Opening post')
    expect(screen.queryByTestId('pending-profile-overlay')).toBeNull()
  })

  it('never shows the progress bar when the pathname changes within the delay', () => {
    const { rerender } = render(<StatusPage />)
    fireEvent.click(screen.getByText('Open'))
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS - 100)
    })

    mockPathname.mockReturnValue('/@alice@example.com/abc')
    rerender(<StatusPage />)
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS)
    })

    expect(statusOverlay()).toBeNull()
  })

  it('clears the progress bar when the pathname changes', () => {
    const { rerender } = render(<StatusPage />)
    fireEvent.click(screen.getByText('Open'))
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS)
    })
    expect(statusOverlay()).toBeInTheDocument()

    mockPathname.mockReturnValue('/@alice@example.com/abc')
    rerender(<StatusPage />)

    expect(statusOverlay()).toBeNull()
  })

  it('clears the progress bar after the safety timeout', () => {
    render(<StatusPage />)
    fireEvent.click(screen.getByText('Open'))
    act(() => {
      vi.advanceTimersByTime(PENDING_NAVIGATION_TIMEOUT_MS - 1)
    })
    expect(statusOverlay()).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(statusOverlay()).toBeNull()
  })

  it('does not show a progress bar for the current path', () => {
    mockPathname.mockReturnValue('/@alice@example.com/abc')
    render(<StatusPage />)

    fireEvent.click(screen.getByText('Open'))
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS)
    })

    expect(mockPush).toHaveBeenCalledWith('/@alice@example.com/abc')
    expect(statusOverlay()).toBeNull()
  })

  const openAndShow = () => {
    fireEvent.click(screen.getByText('Open'))
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS)
    })
    expect(statusOverlay()).toBeInTheDocument()
  }

  it('clears when a same-tab link is clicked and the pathname stays', () => {
    render(<StatusPage />)
    openAndShow()

    fireEvent.click(screen.getByText('Notifications'))

    expect(statusOverlay()).toBeNull()
  })

  it('clears on popstate', () => {
    render(<StatusPage />)
    openAndShow()

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(statusOverlay()).toBeNull()
  })

  it('clears the pending status on pageshow', () => {
    render(<StatusPage />)
    openAndShow()

    act(() => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true })
      )
    })

    expect(statusOverlay()).toBeNull()
  })

  it("keeps the progress bar on a fresh load's own pageshow", () => {
    render(<StatusPage />)
    openAndShow()

    act(() => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: false })
      )
    })

    expect(statusOverlay()).toBeInTheDocument()
  })

  it('keeps the progress bar on a modified click', () => {
    render(<StatusPage />)
    openAndShow()

    fireEvent.click(screen.getByText('Notifications'), { metaKey: true })

    expect(statusOverlay()).toBeInTheDocument()
  })

  it('a profile click replaces a shown progress bar with the profile skeleton', () => {
    render(<StatusPage />)
    openAndShow()

    fireEvent.click(screen.getByText('Bob'))

    expect(screen.queryByTestId('pending-profile-overlay')).toBeInTheDocument()
    expect(statusOverlay()).toBeNull()
  })

  it('shows the profile overlay when a post opens after a profile click', () => {
    render(<StatusPage />)

    fireEvent.click(screen.getByText('Bob'))
    fireEvent.click(screen.getByText('Open'))
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS + 100)
    })

    expect(screen.queryByTestId('pending-profile-overlay')).toBeInTheDocument()
    expect(statusOverlay()).toBeNull()
  })

  it('hides the shown progress bar again on a second open and restarts the delay', () => {
    render(<StatusPage />)
    openAndShow()

    fireEvent.click(screen.getByText('Open'))
    expect(statusOverlay()).toBeNull()

    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS - 1)
    })
    expect(statusOverlay()).toBeNull()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(statusOverlay()).toBeInTheDocument()
  })

  it('falls back to router.push without a provider', () => {
    render(<OpenButton />)

    fireEvent.click(screen.getByText('Open'))

    expect(mockPush).toHaveBeenCalledWith('/@alice@example.com/abc')
  })
})

describe('pressed row and plain post links', () => {
  beforeEach(() => {
    mockPathname.mockReturnValue('/')
    mockPush.mockClear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  const row = () => screen.getByTestId('row')

  it('dims the row a post is opened from at once, before the bar', () => {
    render(<StatusPage />)

    fireEvent.click(screen.getByText('Open'))

    expect(row()).toHaveAttribute(OPENING_ROW_ATTRIBUTE)
    expect(row()).toHaveAttribute('aria-busy', 'true')
    expect(statusOverlay()).toBeNull()
  })

  it('dims only a marked row, never a card that merely wraps it', () => {
    render(
      <PendingProfileNavigationProvider>
        <article data-testid="card">
          <div data-testid="part" data-open-row="">
            <OpenButton />
          </div>
        </article>
      </PendingProfileNavigationProvider>
    )

    fireEvent.click(screen.getByText('Open'))

    expect(screen.getByTestId('part')).toHaveAttribute(OPENING_ROW_ATTRIBUTE)
    expect(screen.getByTestId('card')).not.toHaveAttribute(
      OPENING_ROW_ATTRIBUTE
    )
  })

  it('opens once and dims once through a real timestamp link', async () => {
    const status = createMockNote({
      id: 'https://activities.local/users/alice/statuses/1',
      publicId: 'p1',
      text: 'Ride'
    })
    const LinkRow = () => {
      const open = useOpenStatusPath()
      return (
        <article data-testid="row" data-open-row="">
          <StatusDetailLink
            status={status}
            onOpenStatus={async (target) => {
              const path = await getStatusDetailPathClient(target)
              if (path) open(path)
            }}
          >
            5m
          </StatusDetailLink>
        </article>
      )
    }
    render(
      <PendingProfileNavigationProvider>
        <LinkRow />
        <PendingProfileOverlay variant="signed-in" />
      </PendingProfileNavigationProvider>
    )

    fireEvent.click(screen.getByRole('link', { name: '5m' }))
    await act(async () => {
      for (let tick = 0; tick < 5; tick += 1) await Promise.resolve()
    })

    expect(mockPush).toHaveBeenCalledTimes(1)
    expect(row()).toHaveAttribute(OPENING_ROW_ATTRIBUTE)
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS)
    })
    expect(statusOverlay()).toBeInTheDocument()
  })

  it('undims the row when the post arrives', () => {
    const { rerender } = render(<StatusPage />)
    fireEvent.click(screen.getByText('Open'))

    mockPathname.mockReturnValue('/@alice@example.com/abc')
    rerender(<StatusPage />)

    expect(row()).not.toHaveAttribute(OPENING_ROW_ATTRIBUTE)
  })

  it('undims the row when the open is abandoned', () => {
    render(<StatusPage />)
    fireEvent.click(screen.getByText('Open'))

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(row()).not.toHaveAttribute(OPENING_ROW_ATTRIBUTE)
  })

  it('does not dim a row for an open from code with no click', () => {
    const Opener = () => {
      const open = useOpenStatusPath()
      const opened = useRef(false)
      useEffect(() => {
        if (opened.current) return
        opened.current = true
        open('/@alice@example.com/abc')
      }, [open])
      return <article data-testid="row" data-open-row="" />
    }
    render(
      <PendingProfileNavigationProvider>
        <Opener />
      </PendingProfileNavigationProvider>
    )

    expect(row()).not.toHaveAttribute(OPENING_ROW_ATTRIBUTE)
  })

  it('gives a plain link to a post the same feedback', () => {
    render(<StatusPage />)

    fireEvent.click(screen.getByText('Activity link'))
    expect(row()).toHaveAttribute(OPENING_ROW_ATTRIBUTE)
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS)
    })

    expect(statusOverlay()).toBeInTheDocument()
  })

  it('leaves a link to a profile sub-page alone', () => {
    render(<StatusPage />)

    fireEvent.click(screen.getByText('Followers'))
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS)
    })

    expect(row()).not.toHaveAttribute(OPENING_ROW_ATTRIBUTE)
    expect(statusOverlay()).toBeNull()
  })

  it('leaves a modified click on a post link alone', () => {
    render(<StatusPage />)

    fireEvent.click(screen.getByText('Activity link'), { metaKey: true })
    act(() => {
      vi.advanceTimersByTime(PENDING_STATUS_DELAY_MS)
    })

    expect(row()).not.toHaveAttribute(OPENING_ROW_ATTRIBUTE)
    expect(statusOverlay()).toBeNull()
  })
})
