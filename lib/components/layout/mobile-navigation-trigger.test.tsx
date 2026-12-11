/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import {
  MobileNavigationProvider,
  useMobileNavigation
} from './mobile-navigation-context'
import {
  FLOATING_TRIGGER_SCROLL_SLOP_PX,
  FLOATING_TRIGGER_TOP_PX,
  MobileNavigationTrigger
} from './mobile-navigation-trigger'

const StatusProbe = () => {
  const nav = useMobileNavigation()
  return <div data-testid="status-probe">{String(nav?.isOpen)}</div>
}

describe('MobileNavigationTrigger', () => {
  it('renders null outside of MobileNavigationProvider', () => {
    const { container } = render(<MobileNavigationTrigger />)
    expect(container.firstChild).toBeNull()
  })

  it('renders a bar button named "Open navigation" with no count', () => {
    render(
      <MobileNavigationProvider>
        <MobileNavigationTrigger />
      </MobileNavigationProvider>
    )

    const button = screen.getByRole('button', { name: 'Open navigation' })
    expect(button).not.toHaveAttribute('data-floating-nav-trigger')
    expect(button.textContent).toBe('')
  })

  it('opens navigation drawer when clicked', () => {
    render(
      <MobileNavigationProvider>
        <MobileNavigationTrigger />
        <StatusProbe />
      </MobileNavigationProvider>
    )

    expect(screen.getByTestId('status-probe')).toHaveTextContent('false')
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }))
    expect(screen.getByTestId('status-probe')).toHaveTextContent('true')
  })

  describe('floating variant while the page scrolls', () => {
    const renderFloating = () =>
      render(
        <MobileNavigationProvider>
          <MobileNavigationTrigger variant="floating" />
          <StatusProbe />
        </MobileNavigationProvider>
      )
    const button = () => screen.getByRole('button', { name: 'Open navigation' })
    const scrollTo = (y: number) =>
      act(() => {
        Object.defineProperty(window, 'scrollY', {
          value: y,
          configurable: true
        })
        fireEvent.scroll(window)
      })
    const scroll = () => scrollTo(FLOATING_TRIGGER_TOP_PX + 200)

    beforeEach(() => {
      Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
      // A long feed: jsdom lays nothing out, so its page has no height.
      Object.defineProperty(document.documentElement, 'scrollHeight', {
        value: 5000,
        configurable: true
      })
    })

    afterEach(() => {
      cleanup()
      vi.restoreAllMocks()
      Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
      // Back to jsdom's own (prototype) value.
      delete (document.documentElement as { scrollHeight?: number })
        .scrollHeight
    })

    it('renders with rounded-md, border-input, and control-edge inset shadow', () => {
      renderFloating()
      expect(button()).toHaveClass(
        'rounded-md',
        'border-input',
        'shadow-[inset_0_-2px_0_var(--control-edge)]'
      )
      expect(button()).not.toHaveClass('rounded-full')
      expect(button()).not.toHaveClass('shadow-md')
    })

    it('hides once the page scrolls down past the top, and is not clickable then', () => {
      renderFloating()
      expect(button()).not.toHaveAttribute('data-scroll-hidden')

      // Near the top it stays, however it moves.
      scrollTo(FLOATING_TRIGGER_TOP_PX)
      expect(button()).not.toHaveAttribute('data-scroll-hidden')

      scrollTo(FLOATING_TRIGGER_TOP_PX + 100)
      expect(button()).toHaveAttribute('data-scroll-hidden')
      expect(button()).toHaveClass('pointer-events-none', 'opacity-0')
    })

    it('returns while scrolling back up, measured from the furthest point', () => {
      renderFloating()
      scrollTo(400)
      scrollTo(600)
      expect(button()).toHaveAttribute('data-scroll-hidden')

      // A finger's jitter does not bring it back.
      scrollTo(600 - FLOATING_TRIGGER_SCROLL_SLOP_PX)
      expect(button()).toHaveAttribute('data-scroll-hidden')

      scrollTo(600 - FLOATING_TRIGGER_SCROLL_SLOP_PX - 1)
      expect(button()).not.toHaveAttribute('data-scroll-hidden')
      expect(button()).not.toHaveClass('pointer-events-none')

      // And it hides again once the reader heads down.
      scrollTo(500)
      scrollTo(500 + FLOATING_TRIGGER_SCROLL_SLOP_PX + 1)
      expect(button()).toHaveAttribute('data-scroll-hidden')
    })

    it('shows at the top again', () => {
      renderFloating()
      scrollTo(800)
      expect(button()).toHaveAttribute('data-scroll-hidden')
      scrollTo(0)
      expect(button()).not.toHaveAttribute('data-scroll-hidden')
    })

    it('comes back for a keyboard or screen reader that reaches it', () => {
      renderFloating()
      scroll()
      expect(button()).toHaveClass(
        'focus:pointer-events-auto',
        'focus:opacity-100'
      )
    })

    it('comes back at the top of a page no taller than the viewport', () => {
      renderFloating()
      scrollTo(800)
      expect(button()).toHaveAttribute('data-scroll-hidden')
      // A tab with little in it: the page now fits the viewport.
      Object.defineProperty(document.documentElement, 'scrollHeight', {
        value: window.innerHeight,
        configurable: true
      })
      scrollTo(0)
      expect(button()).not.toHaveAttribute('data-scroll-hidden')
    })

    it('drops the focus a tap left on it as it hides', () => {
      renderFloating()
      // A tap closes the drawer, and Radix hands focus back to the trigger.
      fireEvent.pointerDown(document.body)
      button().focus()
      expect(button()).toHaveFocus()
      scrollTo(800)
      expect(button()).toHaveAttribute('data-scroll-hidden')
      expect(button()).not.toHaveFocus()
    })

    it("keeps a keyboard reader's focus as it hides", () => {
      renderFloating()
      fireEvent.keyDown(document.body, { key: 'Tab' })
      button().focus()
      scrollTo(800)
      expect(button()).toHaveAttribute('data-scroll-hidden')
      expect(button()).toHaveFocus()
    })

    it('drops focus a tap hands back while it is already hidden', () => {
      renderFloating()
      fireEvent.keyDown(document.body, { key: 'Tab' })
      button().focus()
      scrollTo(800)
      expect(button()).toHaveAttribute('data-scroll-hidden')
      // The keyboard reader opens the drawer, then taps outside to close it;
      // Radix focuses the still-hidden trigger again.
      fireEvent.pointerDown(document.body)
      button().blur()
      button().focus()
      scrollTo(900)
      expect(button()).toHaveAttribute('data-scroll-hidden')
      expect(button()).not.toHaveFocus()
    })

    it('does not count a lone modifier key as keyboard use', () => {
      renderFloating()
      fireEvent.pointerDown(document.body)
      button().focus()
      fireEvent.keyDown(document.body, { key: 'Shift' })
      scrollTo(800)
      expect(button()).toHaveAttribute('data-scroll-hidden')
      expect(button()).not.toHaveFocus()
    })

    it('ignores the bounce past the bottom of the page', () => {
      renderFloating()
      const maxY = 5000 - window.innerHeight
      scrollTo(maxY - 400)
      // iOS rubber-band: past the end, then settling back to it.
      scrollTo(maxY + 40)
      scrollTo(maxY)
      expect(button()).toHaveAttribute('data-scroll-hidden')
    })

    it('is never hidden with the drawer open', () => {
      renderFloating()
      fireEvent.click(button())
      expect(screen.getByTestId('status-probe')).toHaveTextContent('true')
      const trigger = document.querySelector(
        '[data-floating-nav-trigger]'
      ) as HTMLElement
      scroll()
      expect(trigger).not.toHaveAttribute('data-scroll-hidden')
    })

    it('never hides the bar variant', () => {
      render(
        <MobileNavigationProvider>
          <MobileNavigationTrigger />
        </MobileNavigationProvider>
      )
      scroll()
      expect(button()).not.toHaveAttribute('data-scroll-hidden')
    })

    it('listens passively and removes its listeners on unmount', () => {
      const add = vi.spyOn(window, 'addEventListener')
      const remove = vi.spyOn(window, 'removeEventListener')
      const { unmount } = renderFloating()

      const scrollCall = add.mock.calls.find(([type]) => type === 'scroll')
      expect(scrollCall?.[2]).toEqual({ passive: true })

      const keyCall = add.mock.calls.find(([type]) => type === 'keydown')
      const pointerCall = add.mock.calls.find(
        ([type]) => type === 'pointerdown'
      )
      expect(keyCall?.[2]).toBe(true)
      expect(pointerCall?.[2]).toBe(true)

      scroll()
      unmount()
      expect(remove).toHaveBeenCalledWith('scroll', scrollCall?.[1])
      expect(remove).toHaveBeenCalledWith('keydown', keyCall?.[1], true)
      expect(remove).toHaveBeenCalledWith('pointerdown', pointerCall?.[1], true)
    })
  })
})
