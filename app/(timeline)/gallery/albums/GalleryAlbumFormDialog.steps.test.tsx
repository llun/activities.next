/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { GalleryAlbumFormDialog } from '@/app/(timeline)/gallery/albums/GalleryAlbumFormDialog'
import { createGalleryAlbum } from '@/lib/client'
import { buildAlbumCard } from '@/lib/components/gallery/__fixtures__/galleryAlbums'
import { buildGalleryItem } from '@/lib/components/gallery/__fixtures__/galleryItems'

vi.mock('@/lib/client', () => ({
  addGalleryAlbumItems: vi.fn(),
  createGalleryAlbum: vi.fn(),
  updateGalleryAlbum: vi.fn()
}))

vi.mock('@/lib/client/galleryAlbums', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/client/galleryAlbums')
  >('@/lib/client/galleryAlbums')
  return { ...actual, GALLERY_ALBUM_ITEMS_BATCH: 2 }
})

// The picker has its own tests: here it only reports picks.
vi.mock('@/app/(timeline)/gallery/albums/GalleryAlbumPicker', () => ({
  GalleryAlbumPicker: ({
    albumId,
    selected,
    onChange,
    onFirstItemChange,
    onItemsLoaded,
    capacity,
    existingIds,
    seedItems,
    disabled,
    initialFilters
  }: {
    albumId?: string
    seedItems?: { mediaId: string }[]
    selected: string[]
    onChange: (ids: string[]) => void
    onFirstItemChange?: (item: unknown) => void
    onItemsLoaded?: (items: unknown[]) => void
    capacity: number
    existingIds?: string[]
    disabled?: boolean
    initialFilters?: unknown
  }) => (
    <div>
      <span data-testid="album-id">{albumId}</span>
      <span data-testid="capacity">{capacity}</span>
      <span data-testid="existing">{existingIds?.join(',')}</span>
      <span data-testid="seed">
        {seedItems?.map((item) => item.mediaId).join(',')}
      </span>
      <span data-testid="picker-disabled">{String(Boolean(disabled))}</span>
      <span data-testid="picker-initial-filters">
        {initialFilters ? JSON.stringify(initialFilters) : 'none'}
      </span>
      <button
        type="button"
        onClick={() => {
          onChange(['m1', 'm2', 'm3'])
          onFirstItemChange?.(buildGalleryItem('m1'))
          onItemsLoaded?.([
            namedItem('m1', 'Kingfisher'),
            namedItem('m2', 'Heron'),
            namedItem('m3', 'Egret')
          ])
        }}
      >
        pick three
      </button>
      <button
        type="button"
        onClick={() => {
          onChange(['m1', 'm2', 'm3', 'm4', 'm5'])
          onFirstItemChange?.(buildGalleryItem('m1'))
          onItemsLoaded?.([
            namedItem('m1', 'Kingfisher'),
            namedItem('m2', 'Heron'),
            namedItem('m3', 'Egret'),
            namedItem('m4', 'Ibis'),
            namedItem('m5', 'Stork')
          ])
        }}
      >
        pick five
      </button>
      <button
        type="button"
        onClick={() => {
          onChange(['m1'])
          onFirstItemChange?.(buildGalleryItem('m1'))
          onItemsLoaded?.([namedItem('m1', 'Kingfisher')])
        }}
      >
        pick one
      </button>
      <button
        type="button"
        onClick={() => {
          // A Select day pick the dialog has no entity for (unloaded), with
          // the first pick still the picker's cover.
          onChange(['m1', 'm2', 'm3', 'z9'])
          onFirstItemChange?.(buildGalleryItem('m1'))
          onItemsLoaded?.([
            namedItem('m1', 'Kingfisher'),
            namedItem('m2', 'Heron'),
            namedItem('m3', 'Egret')
          ])
        }}
      >
        pick with unloaded
      </button>
      <button
        type="button"
        onClick={() => onItemsLoaded?.([namedItem('z9', 'Puffin')])}
      >
        hydrate picked photo
      </button>
      <span data-testid="picked">{selected.join(',')}</span>
    </div>
  )
}))

const namedItem = (mediaId: string, name: string) =>
  buildGalleryItem(mediaId, {
    subject: {
      name,
      scientificName: null,
      category: null,
      taxonKey: null,
      taxonPath: null
    }
  })

const create = vi.mocked(createGalleryAlbum)

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// A phone (below md) or a wider screen, as the dialog's media query reads it.
const stubViewport = (phone: boolean) =>
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: phone && query.includes('max-width: 47.99rem'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  )

const renderDialog = () => {
  const onSaved = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <GalleryAlbumFormDialog
      open
      ownerId="owner"
      intent="create"
      onOpenChange={onOpenChange}
      onSaved={onSaved}
    />
  )
  return { onSaved, onOpenChange }
}

describe('GalleryAlbumFormDialog on a phone', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    create.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('asks for the details first, with the photos out of the way', () => {
    stubViewport(true)
    renderDialog()

    expect(screen.getByTestId('album-create-step')).toHaveTextContent(
      'Step 1 of 2 · Details'
    )
    expect(screen.getByTestId('album-details-fields')).not.toHaveClass('hidden')
    expect(screen.getByTestId('album-photos-step')).toHaveClass('hidden')
    expect(screen.queryByTestId('album-picks-strip')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Create album' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Next: choose photos' })
    ).toBeInTheDocument()
  })

  it('needs a title before the photos, and never creates from the details step', () => {
    stubViewport(true)
    renderDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Next: choose photos' }))
    expect(screen.getByText('Give the album a title.')).toBeInTheDocument()
    expect(screen.getByLabelText('Title')).toHaveFocus()
    expect(screen.getByTestId('album-create-step')).toHaveTextContent(
      'Step 1 of 2'
    )

    // Enter in the title submits the form: it moves on, it does not create.
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Kruger' }
    })
    fireEvent.submit(screen.getByLabelText('Title').closest('form')!)
    expect(create).not.toHaveBeenCalled()
    expect(screen.getByTestId('album-create-step')).toHaveTextContent(
      'Step 2 of 2 · Photos'
    )
    // The title it was typed in is hidden now: focus moves to the step line.
    expect(screen.getByTestId('album-create-step')).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByLabelText('Title')).toHaveFocus()
  })

  it('creates nothing from the photos step until a photo is chosen', () => {
    stubViewport(true)
    renderDialog()
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Kruger' }
    })
    // A double tap: the second lands on Create, which replaced Next.
    fireEvent.click(screen.getByRole('button', { name: 'Next: choose photos' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create album' }))

    expect(create).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Choose at least one photo.'
    )

    // Back on the details step, the error about the hidden picker goes too.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('gives the photos step the whole dialog, with Back to the details', async () => {
    stubViewport(true)
    renderDialog()
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Kruger' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Next: choose photos' }))

    expect(screen.getByTestId('album-details-fields')).toHaveClass('hidden')
    expect(screen.getByTestId('album-photos-step')).not.toHaveClass('hidden')
    expect(screen.getByRole('dialog')).toHaveClass('h-[90dvh]')
    fireEvent.click(await screen.findByText('pick three'))
    expect(screen.getByTestId('picked')).toHaveTextContent('m1,m2,m3')

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByTestId('album-create-step')).toHaveTextContent(
      'Step 1 of 2'
    )
    // The picks survive the trip back.
    expect(screen.getByTestId('picked')).toHaveTextContent('m1,m2,m3')
    expect(screen.getByLabelText('Title')).toHaveValue('Kruger')
  })

  it('creates the album from the photos step', async () => {
    stubViewport(true)
    create.mockResolvedValue({
      added: ['m1'],
      existing: [],
      skipped: [],
      album: buildAlbumCard('new')
    })
    const { onSaved } = renderDialog()
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Kruger' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Next: choose photos' }))
    fireEvent.click(await screen.findByText('pick one'))
    fireEvent.click(screen.getByRole('button', { name: 'Create album' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('new'))
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Kruger', mediaIds: ['m1'] })
    )
  })

  it('stays one dialog from md up', () => {
    stubViewport(false)
    renderDialog()

    expect(screen.queryByTestId('album-create-step')).not.toBeInTheDocument()
    expect(screen.getByTestId('album-details-fields')).not.toHaveClass('hidden')
    expect(screen.getByTestId('album-photos-step')).not.toHaveClass('hidden')
    expect(
      screen.getByRole('button', { name: 'Create album' })
    ).toBeInTheDocument()
  })
})
