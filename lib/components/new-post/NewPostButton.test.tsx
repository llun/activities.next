/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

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

  it('renders nothing outside a signed-in page', () => {
    const { container } = render(<NewPostButton variant="sidebar" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('is a full-width primary "New post" keycap in the sidebar', () => {
    renderWith('sidebar')
    const button = screen.getByRole('button', { name: 'New post' })
    expect(button).toHaveAttribute('data-variant', 'default')
    expect(button).toHaveClass('w-full')
    expect(button).toHaveAttribute('aria-keyshortcuts', 'n')
    fireEvent.click(button)
    expect(context.openNewPost).toHaveBeenCalledTimes(1)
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
