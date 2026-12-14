/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { buildGalleryItem } from '@/lib/components/gallery/__fixtures__/galleryItems'

import { GalleryAlbumHero } from './GalleryAlbumHero'

vi.mock('@/lib/components/posts/media', async () => {
  const { focalPointToCssObjectPosition } =
    await import('@/lib/utils/focalPoint')
  return {
    Media: ({
      attachment
    }: {
      attachment?: { url: string; focus?: { x: number; y: number } | null }
    }) => (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={attachment?.url}
        alt=""
        data-testid="cover"
        style={{
          objectPosition: focalPointToCssObjectPosition(attachment?.focus)
        }}
      />
    )
  }
})

describe('GalleryAlbumHero', () => {
  it('puts the title, dates and country over the cover', () => {
    render(
      <GalleryAlbumHero
        title="Kruger"
        cover={buildGalleryItem('c1')}
        dateRange="12 – 19 Sep 2026"
        countryName="South Africa"
      />
    )

    expect(
      screen.getByRole('heading', { level: 1, name: 'Kruger' })
    ).toBeVisible()
    expect(
      screen.getByText('12 – 19 Sep 2026 · South Africa')
    ).toBeInTheDocument()
    expect(screen.getByTestId('cover')).toBeInTheDocument()
  })

  it('leaves out the country when there is none, and the subtitle when nothing is dated', () => {
    const { rerender } = render(
      <GalleryAlbumHero
        title="Kruger"
        cover={buildGalleryItem('c1')}
        dateRange="12 Sep 2026"
        countryName={null}
      />
    )
    expect(screen.getByText('12 Sep 2026')).toBeInTheDocument()

    rerender(
      <GalleryAlbumHero
        title="Kruger"
        cover={buildGalleryItem('c1')}
        dateRange=""
        countryName="South Africa"
      />
    )
    expect(screen.queryByText(/South Africa/)).not.toBeInTheDocument()
  })

  it('crops a cover with no focal point around its upper third', () => {
    render(
      <GalleryAlbumHero
        title="Kruger"
        cover={buildGalleryItem('c1')}
        dateRange=""
        countryName={null}
      />
    )
    expect(screen.getByTestId('cover').style.objectPosition).toBe('50% 33%')
  })

  it('keeps the cover’s own focal point', () => {
    const base = buildGalleryItem('c1')
    render(
      <GalleryAlbumHero
        title="Kruger"
        cover={{
          ...base,
          attachment: { ...base.attachment, focus: { x: -0.5, y: -0.5 } }
        }}
        dateRange=""
        countryName={null}
      />
    )
    expect(screen.getByTestId('cover').style.objectPosition).toBe('25% 75%')
  })

  it('is 16:9 at every width', () => {
    const { container } = render(
      <GalleryAlbumHero
        title="Kruger"
        cover={buildGalleryItem('c1')}
        dateRange=""
        countryName={null}
      />
    )
    expect(container.firstElementChild).toHaveClass('aspect-video')
    expect(container.firstElementChild).not.toHaveClass('aspect-[4/3]')
  })

  it('clamps a long title to the frame, keeping it whole in the heading', () => {
    const title = 'A very long album title '.repeat(5).trim()
    render(
      <GalleryAlbumHero
        title={title}
        cover={buildGalleryItem('c1')}
        dateRange=""
        countryName={null}
      />
    )

    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent(title)
    expect(heading).toHaveAttribute('title', title)
    expect(heading).toHaveClass('line-clamp-2', 'sm:line-clamp-3')
  })

  it('titles at h2 under a layout that has the page’s h1', () => {
    render(
      <GalleryAlbumHero
        title="Kruger"
        cover={buildGalleryItem('c1')}
        dateRange=""
        countryName={null}
        titleAs="h2"
      />
    )
    expect(
      screen.getByRole('heading', { level: 2, name: 'Kruger' })
    ).toBeVisible()
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
  })

  it('is a plain heading when no photo is visible to use as a cover', () => {
    render(
      <GalleryAlbumHero
        title="Kruger"
        cover={null}
        dateRange="12 Sep 2026"
        countryName={null}
      />
    )

    expect(
      screen.getByRole('heading', { level: 1, name: 'Kruger' })
    ).toBeVisible()
    expect(screen.queryByTestId('cover')).not.toBeInTheDocument()
    expect(screen.getByText('12 Sep 2026')).toBeInTheDocument()
  })
})
