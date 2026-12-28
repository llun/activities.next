/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { RssLink } from './rss-link'

describe('RssLink', () => {
  it('is an icon link named "RSS feed" to the feed', () => {
    render(<RssLink href="https://llun.social/@river.rss" />)

    const link = screen.getByRole('link', { name: 'RSS feed' })
    expect(link).toHaveAttribute('href', 'https://llun.social/@river.rss')
    expect(link).toHaveAttribute('type', 'application/rss+xml')
    // An outline icon button, the size of the header's other controls.
    expect(link).toHaveAttribute('data-size', 'icon')
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(link).toHaveTextContent('')
  })

  it('names a feed that is not the page’s only one', () => {
    render(<RssLink href="/f.rss" label="Fitness RSS feed" />)
    expect(
      screen.getByRole('link', { name: 'Fitness RSS feed' })
    ).toHaveAttribute('title', 'Fitness RSS feed')
  })
})
