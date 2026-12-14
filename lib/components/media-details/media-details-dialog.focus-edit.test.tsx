/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor
} from '@testing-library/react'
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

const { STORED_ID } = vi.hoisted(() => ({
  STORED_ID: 'https://activities.local/users/llun/statuses/post-1'
}))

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
          onClick={() => onEdited(item.id, media, { updated: [], skipped: [] })}
        >
          Save gallery only
        </button>
        <button
          type="button"
          onClick={() =>
            onEdited(item.id, media, { updated: [STORED_ID], skipped: [] })
          }
        >
          Save and update the post
        </button>
        <button
          type="button"
          onClick={() =>
            onEdited(item.id, media, {
              updated: [STORED_ID],
              skipped: [`${STORED_ID}-2`]
            })
          }
        >
          Save and update some posts
        </button>
      </div>
    )
  }
}))

const updateNoteMock = vi.mocked(updateNote)
// The editor names posts by their stored ids; the item carries the client id.
const CLIENT_ID = '01936d2e-7b1a-7c3e-8f00-000000000001'
const POST = {
  statusId: CLIENT_ID,
  href: `/@llun@activities.local/${CLIENT_ID}`
}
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
        statusId: CLIENT_ID,
        mediaAttributes: [{ id: 'a', focus: '0.5,-0.05' }]
      })
    )
    expect(updateMediaDetailsMock).not.toHaveBeenCalled()
  })

  it('keeps the focal point off when the edit skipped one of the photo’s posts', async () => {
    renderDialog([makeItem('a', { post: POST })], { context: 'gallery' })

    fireEvent.click(
      screen.getByRole('button', { name: 'Save and update some posts' })
    )
    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    save()

    await waitFor(() =>
      expect(updateMediaDetailsMock).toHaveBeenCalledWith('a', {
        focus: '0.5,-0.05'
      })
    )
    expect(updateNoteMock).not.toHaveBeenCalled()
  })
  it('drops a point moved on the frame the edit replaced, so Save never sends it onto the new file', async () => {
    renderDialog([makeItem('a', { focus: { x: -0.5, y: 0.5 } })], {
      context: 'gallery'
    })

    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    expect(target()).toHaveAccessibleName(
      'Focal point, 25% from the left and 28% from the top'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save gallery only' }))
    expect(target()).toHaveAccessibleName(
      'Focal point, 75% from the left and 50% from the top'
    )
    save()

    // Let any save the press started settle before reading what it sent.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    for (const [, fields] of updateMediaDetailsMock.mock.calls) {
      expect(fields).not.toHaveProperty('focus')
    }
  })

  it('shows the new file’s point after a saved point and then a photo edit', async () => {
    renderDialog([makeItem('a', { focus: { x: -0.5, y: 0.5 } })], {
      context: 'gallery'
    })

    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    save()
    await waitFor(() =>
      expect(updateMediaDetailsMock).toHaveBeenCalledWith('a', {
        focus: '-0.5,0.45'
      })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save gallery only' }))

    expect(target()).toHaveAccessibleName(
      'Focal point, 75% from the left and 50% from the top'
    )
  })
})
