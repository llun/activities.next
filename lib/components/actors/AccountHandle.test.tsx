/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { AccountHandle } from './AccountHandle'

describe('AccountHandle', () => {
  it('shows a fediverse handle in full', () => {
    render(<AccountHandle handle="@maya@example.com" />)
    expect(screen.getByText('@maya@example.com')).toBeInTheDocument()
    expect(screen.queryByTitle('Bluesky')).not.toBeInTheDocument()
  })

  it('adds the leading @ when the handle has none', () => {
    render(<AccountHandle handle="maya@example.com" />)
    expect(screen.getByText('@maya@example.com')).toBeInTheDocument()
  })

  it('shows a Bluesky handle short, with the Bluesky mark', () => {
    render(<AccountHandle handle="@maya.bsky.social@bsky.app" />)
    expect(screen.getByText('@maya.bsky.social')).toBeInTheDocument()
    expect(screen.getByTitle('Bluesky')).toBeInTheDocument()
    expect(screen.queryByText(/bsky\.app/)).not.toBeInTheDocument()
  })
})
