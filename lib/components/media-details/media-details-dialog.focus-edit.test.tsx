/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

import { updateMediaDetails, updateNote } from '@/lib/client'
import type { MediaStorageSaveFileOutput } from '@/lib/services/medias/types'

import {
  emptyDetails,
  gears,
  getGalleryGearsMock,
  getMediaMock,
  makeItem,
  renderDialog,
  updateMediaDetailsMock
} from './media-details-dialog.helpers'

vi.mock('@/lib/client', () => ({
  addGalleryAlbumItems: vi.fn(),
  getMediaAlbums: vi.fn(),
  removeGalleryAlbumItems: vi.fn(),
  createGalleryGear: vi.fn(),
  describeMedia: vi.fn(),
  getGalleryGears: vi.fn(),
  getMedia: vi.fn(),
  retryMediaLookups: vi.fn(),
  searchGalleryTaxa: vi.fn(),
  suggestMediaSubjects: vi.fn(),
  updateMediaDetails: vi.fn(),
  updateNote: vi.fn(),
  TaxaSearchUnavailableError: class extends Error {}
}))

// Stands in for the photo editor: one button per way a save can treat the
// photo's posts, each reporting a new file with its own focal point.
vi.mock('@/lib/components/photo-editor/PhotoEditPreview', () => ({
  PhotoEditPreview: ({
    item,
    onEdited,
    children
  }: {
    item: { id: string }
    onEdited: (
      id: string,
      media: MediaStorageSaveFileOutput,
      posts: { updated: string[]; skipped: string[] }
    ) => void
    children: ReactNode
  }) => {
    const media = {
      id: item.id,
      type: 'image',
      mime_type: 'image/jpeg',
      url: `https://example.test/${item.id}-edited.jpg`,
      preview_url: null,
      text_url: null,
      remote_url: null,
      description: null,
      meta: { original: { width: 800, height: 600 }, focus: { x: 0.5, y: 0 } }
    } as unknown as MediaStorageSaveFileOutput
    return (
      <div>
        {children}
        <button
          type="button"
          onClick={() =>
            onEdited(item.id, media, { updated: [], skipped: ['status-1'] })
          }
        >
          Save gallery only
        </button>
        <button
          type="button"
          onClick={() =>
            onEdited(item.id, media, { updated: ['status-1'], skipped: [] })
          }
        >
          Save and update the post
        </button>
      </div>
    )
  }
}))

const updateNoteMock = vi.mocked(updateNote)
const POST = { statusId: 'status-1', href: '/@llun@activities.local/status-1' }
const target = () => screen.getByTestId('focal-point-target')
const save = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Save details' }))

describe('MediaDetailsDialog focal point after a photo edit', () => {
  const originalResizeObserver = global.ResizeObserver

  beforeEach(() => {
    vi.clearAllMocks()
    getGalleryGearsMock.mockResolvedValue(gears)
    getMediaMock.mockImplementation(() => new Promise(() => {}))
    updateMediaDetailsMock.mockImplementation(
      async (id) =>
        ({
          id,
          description: null,
          details: emptyDetails
        }) as unknown as Awaited<ReturnType<typeof updateMediaDetails>>
    )
    updateNoteMock.mockResolvedValue(
      {} as Awaited<ReturnType<typeof updateNote>>
    )
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  afterEach(() => {
    cleanup()
    global.ResizeObserver = originalResizeObserver
  })

  it('opens at the edited file’s own focal point', () => {
    renderDialog([makeItem('a', { post: POST, focus: { x: -0.5, y: 0.5 } })], {
      context: 'gallery'
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save gallery only' }))

    expect(target()).toHaveAccessibleName(
      'Focal point, 75% from the left and 50% from the top'
    )
  })

  it('keeps the focal point off a post the edit was kept out of', async () => {
    renderDialog([makeItem('a', { post: POST })], { context: 'gallery' })

    fireEvent.click(screen.getByRole('button', { name: 'Save gallery only' }))
    expect(
      screen.getByText(/The post still shows the photo as it was posted/)
    ).toBeInTheDocument()
    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    save()

    await waitFor(() =>
      expect(updateMediaDetailsMock).toHaveBeenCalledWith('a', {
        focus: '0.5,-0.05'
      })
    )
    expect(updateNoteMock).not.toHaveBeenCalled()
  })

  it('sends the focal point through a post the edit updated', async () => {
    renderDialog(
      [makeItem('a', { post: { ...POST, showsEarlierFile: true } })],
      {
        context: 'gallery'
      }
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Save and update the post' })
    )
    expect(
      screen.getByText(/Moving it also updates the post/)
    ).toBeInTheDocument()
    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    save()

    await waitFor(() =>
      expect(updateNoteMock).toHaveBeenCalledWith({
        statusId: 'status-1',
        mediaAttributes: [{ id: 'a', focus: '0.5,-0.05' }]
      })
    )
    expect(updateMediaDetailsMock).not.toHaveBeenCalled()
  })
})
