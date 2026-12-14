/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { GALLERY_GRID_CLASSES } from '@/lib/components/gallery/galleryGridClasses'

import { GalleryGridSkeleton } from './GalleryGridSkeleton'

describe('GalleryGridSkeleton', () => {
  it('takes its columns from its container, like the grid', () => {
    const { container } = render(<GalleryGridSkeleton />)

    expect(container.firstElementChild).toHaveClass('@container')
    expect(container.querySelector('[data-grid-skeleton]')).toHaveClass(
      'grid-cols-3',
      '@lg:grid-cols-4',
      '@4xl:grid-cols-6'
    )
  })

  it('renders the grid classes GalleryGrid shares, so nothing reflows on load', () => {
    const { container } = render(<GalleryGridSkeleton />)

    expect(container.querySelector('[data-grid-skeleton]')).toHaveClass(
      ...GALLERY_GRID_CLASSES.split(' ')
    )
  })

  it('draws the requested number of tiles, hidden from assistive tech', () => {
    const { container } = render(<GalleryGridSkeleton tiles={5} />)

    const tiles = container.querySelectorAll('[aria-hidden="true"]')
    expect(tiles).toHaveLength(5)
  })

  it('is silent without a label, so a screen that announces itself says it once', () => {
    render(<GalleryGridSkeleton />)

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('announces its label as one polite status', () => {
    render(<GalleryGridSkeleton label="Loading photos" />)

    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('Loading photos')
  })
})
