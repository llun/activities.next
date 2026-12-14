/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

import { updateMediaDetails, updateNote } from '@/lib/client'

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

const updateNoteMock = vi.mocked(updateNote)

const POST = {
  statusId: 'status-1',
  href: '/@llun@activities.local/status-1'
}

const target = () => screen.getByTestId('focal-point-target')
const save = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Save details' }))

describe('MediaDetailsDialog focal point', () => {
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

  it('offers a focal point for a photo, not for a video', () => {
    renderDialog([
      makeItem('a', { focus: { x: 0.5, y: 0.5 } }),
      makeItem('v', { mediaType: 'video/mp4' })
    ])

    expect(
      screen.getByRole('heading', { name: 'Focal point' })
    ).toBeInTheDocument()
    expect(screen.getByTestId('focal-point-marker').style.left).toBe('75%')

    fireEvent.click(screen.getByRole('button', { name: 'Next item' }))
    expect(
      screen.queryByRole('heading', { name: 'Focal point' })
    ).not.toBeInTheDocument()
  })

  it('saves a moved focal point to the media with the details, as "x,y"', async () => {
    const { onSaved } = renderDialog([makeItem('a')], { context: 'gallery' })

    fireEvent.keyDown(target(), { key: 'ArrowLeft', shiftKey: true })
    fireEvent.keyDown(target(), { key: 'ArrowUp' })
    save()

    await waitFor(() =>
      expect(updateMediaDetailsMock).toHaveBeenCalledWith('a', {
        focus: '-0.2,0.05'
      })
    )
    expect(updateNoteMock).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith([
        expect.objectContaining({ id: 'a', focus: { x: -0.2, y: 0.05 } })
      ])
    )
  })

  it('sends nothing for a focal point that was not moved', async () => {
    const { onClose } = renderDialog(
      [makeItem('a', { focus: { x: 0.3, y: 0.3 } })],
      { context: 'gallery' }
    )

    fireEvent.keyDown(target(), { key: 'ArrowRight' })
    fireEvent.keyDown(target(), { key: 'ArrowLeft' })
    save()

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(updateMediaDetailsMock).not.toHaveBeenCalled()
  })

  it('updates a posted photo’s post too, leaving its alt text alone', async () => {
    renderDialog([makeItem('a', { post: POST, description: 'A heron' })], {
      context: 'gallery'
    })
    expect(
      screen.getByText(/Moving it also updates the post/)
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reset to center' }))
    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    save()

    await waitFor(() =>
      expect(updateNoteMock).toHaveBeenCalledWith({
        statusId: 'status-1',
        mediaAttributes: [{ id: 'a', focus: '0,-0.05' }]
      })
    )
    // The status route writes it to the media row when the post shows the
    // live file, and keeps it off when the post shows an earlier one.
    expect(updateMediaDetailsMock).not.toHaveBeenCalled()
  })

  it('keeps a focal point off a post that shows an earlier file of the photo', async () => {
    const { onSaved } = renderDialog(
      [
        makeItem('a', {
          post: { ...POST, showsEarlierFile: true },
          description: 'A heron'
        })
      ],
      { context: 'gallery' }
    )
    expect(
      screen.getByText(/The post still shows the photo as it was posted/)
    ).toBeInTheDocument()

    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    save()

    await waitFor(() =>
      expect(updateMediaDetailsMock).toHaveBeenCalledWith('a', {
        focus: '0,-0.05'
      })
    )
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith([
        expect.objectContaining({ id: 'a', focus: { x: 0, y: -0.05 } })
      ])
    )
    expect(updateNoteMock).not.toHaveBeenCalled()
  })

  it('sends only the alt text through a post that shows an earlier file', async () => {
    renderDialog(
      [
        makeItem('a', {
          post: { ...POST, showsEarlierFile: true },
          description: 'A heron'
        })
      ],
      { context: 'gallery' }
    )

    fireEvent.change(screen.getByLabelText('Description (alt text)'), {
      target: { value: 'A grey heron' }
    })
    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    save()

    await waitFor(() =>
      expect(updateNoteMock).toHaveBeenCalledWith({
        statusId: 'status-1',
        mediaAttributes: [{ id: 'a', description: 'A grey heron' }]
      })
    )
    expect(updateMediaDetailsMock).toHaveBeenCalledWith('a', {
      focus: '0,-0.05'
    })
  })

  it('explains instead of offering the picker when the focal point cannot move here', () => {
    renderDialog([
      makeItem('a', {
        focusUnavailable: 'This photo is already in the post.'
      })
    ])

    expect(
      screen.getByText('This photo is already in the post.')
    ).toBeInTheDocument()
    expect(screen.queryByTestId('focal-point-target')).not.toBeInTheDocument()
  })

  it('reports no focal point for a posted photo whose post edit failed', async () => {
    updateNoteMock.mockRejectedValueOnce(new Error('Offline'))
    const { onSaved } = renderDialog([makeItem('a', { post: POST })], {
      context: 'gallery'
    })

    fireEvent.change(screen.getByLabelText('Description (alt text)'), {
      target: { value: 'A heron' }
    })
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Grey heron' }
    })
    fireEvent.keyDown(target(), { key: 'ArrowDown' })
    save()

    expect(await screen.findByText(/Offline/)).toBeVisible()
    expect(onSaved).toHaveBeenCalledWith([
      expect.not.objectContaining({ focus: expect.anything() })
    ])
  })

  it('offers no focal point for audio', () => {
    renderDialog([makeItem('m', { mediaType: 'audio/mp4' })])

    expect(screen.queryByText('Focal point')).not.toBeInTheDocument()
  })
})
