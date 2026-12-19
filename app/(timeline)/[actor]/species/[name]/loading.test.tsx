/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import Loading from './loading'

describe('species loading', () => {
  it('announces itself as busy, without the profile banner or avatar', () => {
    const { container } = render(<Loading />)

    expect(screen.getByText('Loading species')).toBeInTheDocument()
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByLabelText('Loading profile')).not.toBeInTheDocument()
  })

  it('keeps the loaded page’s rows: Back and Copy link, name, figures, grid', () => {
    const { container } = render(<Loading />)
    const busy = container.querySelector('[aria-busy="true"]')!
    expect(busy).toHaveClass('space-y-6', 'md:pt-8')
    expect(
      busy.querySelector(':scope > .flex.items-center.justify-between.gap-3')
    ).not.toBeNull()
    // Name and scientific name, then the category and taxon lines pulled up
    // under them as the loaded page does.
    const lines = busy.querySelectorAll(':scope > [data-slot="skeleton-bar"]')
    expect(lines).toHaveLength(2)
    lines.forEach((line) => expect(line).toHaveClass('-mt-4'))
    expect(screen.getByText('First seen')).toBeInTheDocument()
    expect(
      container.querySelector('[data-slot="gallery-grid-skeleton"]')
    ).not.toBeNull()
  })
})
