/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { GearProductLink, hasGearProductPage } from './GearProductLink'

describe('GearProductLink', () => {
  it('shows the hostname rather than the whole URL', () => {
    render(
      <GearProductLink productUrl="https://www.moots.com/pages/vamoots-rsl?ref=1" />
    )

    const link = screen.getByRole('link', { name: 'Product page: moots.com' })
    expect(link).toHaveAttribute(
      'href',
      'https://www.moots.com/pages/vamoots-rsl?ref=1'
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it.each([
    { description: 'no product page', productUrl: null },
    // Both predate the API's validation, and neither may become an `href`: a
    // `javascript:` URL parses to a perfectly good hostname, and a bare
    // hostname would render as a link back to this origin.
    { description: 'a javascript: URL', productUrl: 'javascript:alert(1)' },
    { description: 'a bare hostname', productUrl: 'moots.com' }
  ])(
    'is a quiet dash for $description, with no add prompt',
    ({ productUrl }) => {
      render(<GearProductLink productUrl={productUrl} />)

      expect(screen.queryByRole('link')).not.toBeInTheDocument()
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
      expect(screen.getByText('—')).toBeInTheDocument()
      expect(screen.getByText('No product page')).toHaveClass('sr-only')
      expect(hasGearProductPage(productUrl)).toBe(false)
    }
  )

  it('knows a real page', () => {
    expect(hasGearProductPage('https://moots.com')).toBe(true)
  })

  it('uses the accessible orange for the link text', () => {
    // `text-primary` is 3.37:1 on the card and fails AA as a foreground;
    // `--primary-text` is the hue tuned per theme to clear it.
    render(<GearProductLink productUrl="https://moots.com" />)

    expect(screen.getByRole('link')).toHaveClass('text-primary-text')
  })
})
