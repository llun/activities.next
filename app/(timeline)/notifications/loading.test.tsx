/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import {
  SKELETON_FILL_CLASS,
  SKELETON_FILL_ROWS
} from '@/lib/components/surface/Skeleton'

import Loading from './loading'

describe('notifications loading', () => {
  it('announces one polite Loading and draws no text on screen', () => {
    const { container } = render(<Loading />)

    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument()
    // The only text in the tree is the screen-reader label.
    expect(container.textContent).toBe('Loading notifications')
  })

  it('runs its rows to the bottom of the screen, as the loaded feed does', () => {
    const { container } = render(<Loading />)
    const frame = container.querySelector('[data-slot="frame"]')

    expect(frame).toHaveClass(SKELETON_FILL_CLASS)
    // Frame divided wraps the rows in one divider list.
    expect(frame?.firstElementChild?.children).toHaveLength(SKELETON_FILL_ROWS)
  })
})
