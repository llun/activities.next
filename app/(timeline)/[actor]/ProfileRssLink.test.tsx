/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { ProfileRssLink } from './ProfileRssLink'

describe('ProfileRssLink', () => {
  it('is an icon link named "RSS feed" to the feed', () => {
    render(<ProfileRssLink href="https://llun.social/@river.rss" />)

    const link = screen.getByRole('link', { name: 'RSS feed' })
    expect(link).toHaveAttribute('href', 'https://llun.social/@river.rss')
    expect(link).toHaveAttribute('type', 'application/rss+xml')
    // An outline icon button, the size of the header's other controls.
    expect(link).toHaveAttribute('data-size', 'icon')
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(link).toHaveTextContent('')
  })
})
