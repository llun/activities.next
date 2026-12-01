/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { BlueskyMark } from './bluesky-mark'

describe('BlueskyMark', () => {
  it('names the network to a screen reader and on hover', () => {
    render(<BlueskyMark />)

    expect(screen.getByText('Bluesky')).toHaveClass('sr-only')
    expect(screen.getByTitle('Bluesky')).toBeInTheDocument()
  })

  it('draws the butterfly, hidden from assistive technology', () => {
    render(<BlueskyMark />)

    // Named once, by the hidden text: the drawing itself says nothing.
    expect(
      screen.getByTitle('Bluesky').querySelector('.lucide-bluesky')
    ).toHaveAttribute('aria-hidden', 'true')
  })

  it('merges a caller class with its own', () => {
    render(<BlueskyMark className="ml-1" />)

    expect(screen.getByTitle('Bluesky')).toHaveClass('ml-1', 'shrink-0')
  })
})
