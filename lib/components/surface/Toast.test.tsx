/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { TOAST_ACTION_CLASS, Toast } from './Toast'

describe('Toast', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('floats at the bottom, above the safe area, the New post button and a sticky save bar', () => {
    render(
      <Toast onDismiss={vi.fn()}>
        <span>Saved</span>
      </Toast>
    )

    const viewport = document.querySelector('[data-slot="toast-viewport"]')
    expect(viewport).toHaveClass(
      'fixed',
      'bottom-[calc(1rem+var(--toast-clearance,var(--new-post-fab-clearance,env(safe-area-inset-bottom,0px))))]'
    )
    const card = document.querySelector('[data-slot="toast"]')
    expect(card).toHaveClass('bg-popover', 'shadow-lg', 'border-overlay-border')
  })

  it('renders in the flow when inline', () => {
    render(
      <Toast inline onDismiss={vi.fn()}>
        <span>Added</span>
      </Toast>
    )

    expect(document.querySelector('[data-slot="toast-viewport"]')).toBeNull()
    expect(document.querySelector('[data-slot="toast"]')).toBeInTheDocument()
  })

  it('has no live region unless the host asks for one', () => {
    const { rerender } = render(
      <Toast onDismiss={vi.fn()}>
        <span>Saved</span>
      </Toast>
    )
    expect(screen.queryByRole('status')).toBeNull()

    rerender(
      <Toast role="status" onDismiss={vi.fn()}>
        <span>Saved</span>
      </Toast>
    )
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
  })

  it('dismisses after its duration, and waits while hovered', () => {
    const onDismiss = vi.fn()
    render(
      <Toast durationMs={1000} onDismiss={onDismiss}>
        <span>Saved</span>
      </Toast>
    )

    const card = document.querySelector('[data-slot="toast"]') as HTMLElement
    fireEvent.mouseEnter(card)
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(onDismiss).not.toHaveBeenCalled()

    fireEvent.mouseLeave(card)
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('keeps waiting while focus is on it after the pointer leaves', () => {
    const onDismiss = vi.fn()
    render(
      <Toast durationMs={1000} onDismiss={onDismiss}>
        <button type="button" className={TOAST_ACTION_CLASS}>
          Undo
        </button>
      </Toast>
    )

    const card = document.querySelector('[data-slot="toast"]') as HTMLElement
    const undo = screen.getByRole('button', { name: 'Undo' })
    const close = screen.getByRole('button', { name: 'Dismiss' })
    fireEvent.mouseEnter(card)
    act(() => undo.focus())
    fireEvent.mouseLeave(card)
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(onDismiss).not.toHaveBeenCalled()

    // Moving to its own close button is still inside it.
    act(() => close.focus())
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(onDismiss).not.toHaveBeenCalled()

    act(() => close.blur())
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('plays its entrance on mount only, and not inline', () => {
    const toast = (key: number, inline = false) => (
      <Toast inline={inline} resetKey={key} onDismiss={vi.fn()} role="status">
        <span>Message {key}</span>
      </Toast>
    )
    const { rerender, unmount } = render(toast(1))
    const card = screen.getByRole('status')
    expect(card).toHaveClass('animate-in', 'slide-in-from-bottom-2')

    // The same element carries the next message, so the animation can't replay.
    rerender(toast(2))
    expect(screen.getByRole('status')).toBe(card)
    expect(card).toHaveTextContent('Message 2')
    unmount()

    render(toast(3, true))
    expect(screen.getByRole('status')).not.toHaveClass('animate-in')
  })

  it('a new message keeps a mouse hover, but not the hover a tap leaves stuck', () => {
    const onDismiss = vi.fn()
    const toast = (key: number) => (
      <Toast durationMs={1000} resetKey={key} onDismiss={onDismiss}>
        <span>Saved</span>
      </Toast>
    )
    const { rerender } = render(toast(1))
    const card = document.querySelector('[data-slot="toast"]') as HTMLElement
    // jsdom has no real :hover; stand in for a pointer resting on the card.
    const matches = card.matches.bind(card)
    vi.spyOn(card, 'matches').mockImplementation(
      (selector) => selector === ':hover' || matches(selector)
    )

    fireEvent.pointerEnter(card, { pointerType: 'mouse' })
    fireEvent.mouseEnter(card)
    rerender(toast(2))
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(onDismiss).not.toHaveBeenCalled()

    fireEvent.pointerDown(card, { pointerType: 'touch' })
    rerender(toast(3))
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('stays until dismissed without a duration, with a touch-sized close', () => {
    const onDismiss = vi.fn()
    render(
      <Toast onDismiss={onDismiss} dismissLabel="Dismiss notification">
        <button type="button" className={TOAST_ACTION_CLASS}>
          Undo
        </button>
      </Toast>
    )

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(onDismiss).not.toHaveBeenCalled()

    const close = screen.getByRole('button', { name: 'Dismiss notification' })
    expect(close).toHaveClass('pointer-coarse:size-10')
    fireEvent.click(close)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
