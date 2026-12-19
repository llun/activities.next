/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import {
  buildGalleryItem,
  buildLifeListEntry
} from '@/lib/components/gallery/__fixtures__/galleryItems'

import { PublicSpeciesView } from './PublicSpeciesView'

vi.mock('@/lib/client', () => ({
  getGalleryMedia: vi.fn()
}))

vi.mock('@/lib/components/gallery/GalleryGrid', () => ({
  GalleryGrid: ({
    items,
    albumsOwnerId,
    captionSubject
  }: {
    items: { mediaId: string }[]
    albumsOwnerId?: string | null
    captionSubject?: boolean
  }) => (
    <div
      data-testid="grid"
      data-albums-owner={albumsOwnerId ?? 'none'}
      data-caption-subject={String(captionSubject)}
    >
      {items.length}
    </div>
  )
}))

const PAGE_URL = 'https://llun.test/@rider@llun.test/species/fratercula-arctica'

const entry = buildLifeListEntry('sci:fratercula arctica', {
  name: 'Atlantic Puffin',
  scientificName: 'Fratercula arctica',
  category: 'bird',
  identificationLevel: 'species',
  count: 2,
  firstSeenAt: '2026-06-14T09:30:00.000Z',
  lastSeenAt: '2026-06-15T09:30:00.000Z'
})

const renderView = (
  props: Partial<Parameters<typeof PublicSpeciesView>[0]> = {}
) =>
  render(
    <PublicSpeciesView
      ownerId="owner-1"
      ownerName="Rider Demo"
      profileHref="/@rider@llun.test"
      pageUrl={PAGE_URL}
      entry={entry}
      liferNumber={1}
      initialPage={{
        items: [buildGalleryItem('1'), buildGalleryItem('2')],
        nextMaxId: null
      }}
      where="United Kingdom"
      {...props}
    />
  )

describe('PublicSpeciesView', () => {
  const writeText = vi.fn()

  beforeEach(() => {
    writeText.mockReset()
    writeText.mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })
  })

  it('names the species with its Lifer number, figures and photos', () => {
    renderView()

    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent('Atlantic Puffin')
    expect(heading).toHaveTextContent('Lifer #1')
    expect(screen.getByText('Fratercula arctica')).toBeInTheDocument()
    expect(screen.getByText('Bird')).toBeInTheDocument()
    expect(screen.getByText('14 Jun 2026')).toBeInTheDocument()
    expect(screen.getByText('15 Jun 2026')).toBeInTheDocument()
    expect(screen.getByText('United Kingdom')).toBeInTheDocument()
    expect(screen.getByTestId('grid')).toHaveTextContent('2')
  })

  it('goes back to the profile and offers no album actions on photos', () => {
    renderView()
    // Every photo is this species, so captions give date and place instead.
    expect(screen.getByTestId('grid')).toHaveAttribute(
      'data-caption-subject',
      'false'
    )

    expect(
      screen.getByRole('link', { name: 'Back to profile, Rider Demo' })
    ).toHaveAttribute('href', '/@rider@llun.test')
    expect(screen.getByTestId('grid')).toHaveAttribute(
      'data-albums-owner',
      'none'
    )
  })

  it('shows no Lifer tag for a row without a number', () => {
    renderView({ liferNumber: null })
    expect(screen.queryByText(/Lifer #/)).not.toBeInTheDocument()
  })

  it('copies the page address', async () => {
    vi.useFakeTimers()
    try {
      renderView()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
      })
      expect(writeText).toHaveBeenCalledWith(PAGE_URL)
      expect(screen.getByRole('status')).toHaveTextContent('Link copied.')
      act(() => vi.advanceTimersByTime(1600))
      expect(screen.getByRole('status')).toHaveTextContent('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells only the owner who else can open the page', () => {
    const { rerender } = renderView()
    expect(screen.queryByRole('note')).not.toBeInTheDocument()

    rerender(
      <PublicSpeciesView
        ownerId="owner-1"
        ownerName="Rider Demo"
        profileHref="/@rider@llun.test"
        pageUrl={PAGE_URL}
        entry={entry}
        liferNumber={1}
        initialPage={{ items: [], nextMaxId: null }}
        ownerNotice="not-public"
      />
    )
    expect(screen.getByRole('note')).toHaveTextContent(
      'Your life list is not on your profile'
    )
    expect(
      screen.getByRole('link', { name: 'Gallery privacy' })
    ).toHaveAttribute('href', '/gallery/privacy')
  })

  it('links the subject’s hashtags', () => {
    renderView({
      commonTag: 'AtlanticPuffin',
      entry: { ...entry, taxonKey: '2481139' }
    })
    // Text links grow to a 44px row under a coarse pointer.
    for (const name of ['View #FraterculaArctica', /^GBIF/, 'Browse posts']) {
      expect(screen.getByRole('link', { name })).toHaveClass(
        'pointer-coarse:min-h-11'
      )
    }
    // Wrapped onto two rows, the hashtag and GBIF links sit 24px apart, so
    // neither's 44px area covers the other's.
    const tagLink = screen.getByRole('link', {
      name: 'View #FraterculaArctica'
    })
    expect(tagLink.parentElement).toBe(
      screen.getByRole('link', { name: /^GBIF/ }).parentElement
    )
    expect(tagLink.parentElement).toHaveClass('pointer-coarse:gap-y-6')
    expect(
      screen.getByRole('heading', {
        name: 'More posts about Atlantic Puffin on the fediverse'
      })
    ).toBeInTheDocument()
    expect(
      screen.getByText('Posts tagged #FraterculaArctica or #AtlanticPuffin.')
    ).toBeInTheDocument()
  })
})
