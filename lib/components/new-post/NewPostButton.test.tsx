/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { NewPostButton } from '@/lib/components/new-post/NewPostButton'
import { NewPostContext } from '@/lib/components/new-post/NewPostContext'
import { TooltipProvider } from '@/lib/components/ui/tooltip'

const context = {
  openNewPost: vi.fn(),
  registerInlineComposer: vi.fn(),
  suppressFloatingButton: vi.fn()
}

const renderWith = (variant: 'sidebar' | 'rail') =>
  render(
    <NewPostContext.Provider value={context}>
      <TooltipProvider>
        <NewPostButton variant={variant} />
      </TooltipProvider>
    </NewPostContext.Provider>
  )

describe('NewPostButton', () => {
  beforeEach(() => context.openNewPost.mockReset())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('renders nothing outside a signed-in page', () => {
    const { container } = render(<NewPostButton variant="sidebar" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('is a small primary pencil keycap in the sidebar, named by its tooltip', () => {
    renderWith('sidebar')
    const button = screen.getByRole('button', { name: 'New post' })
    expect(button).toHaveAttribute('data-variant', 'default')
    expect(button).toHaveAttribute('data-size', 'icon-lg')
    expect(button).not.toHaveTextContent('New post')
    expect(button).not.toHaveClass('w-full')
    expect(button).toHaveAttribute('aria-keyshortcuts', 'n')
    // Radix positions the open tooltip with a ResizeObserver, which jsdom lacks.
    vi.useFakeTimers()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    fireEvent.focus(button)
    expect(screen.getByRole('tooltip')).toHaveTextContent('New post (N)')
    fireEvent.click(button)
    expect(context.openNewPost).toHaveBeenCalledTimes(1)
    // Closing the tooltip arms Radix's 300ms skip-delay timer.
    act(() => vi.runOnlyPendingTimers())
  })

  it('is a named primary icon keycap in the rail', () => {
    renderWith('rail')
    const button = screen.getByRole('button', { name: 'New post' })
    expect(button).toHaveAttribute('data-variant', 'default')
    expect(button).not.toHaveTextContent('New post')
    fireEvent.click(button)
    expect(context.openNewPost).toHaveBeenCalledTimes(1)
  })
})
