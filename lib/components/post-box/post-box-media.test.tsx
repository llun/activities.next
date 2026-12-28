/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { StrictMode, useState } from 'react'

import {
  createNote,
  deleteUnpostedFitnessFile,
  deleteUnpostedMedia,
  getGallerySettings,
  getMedia,
  uploadFitnessFile
} from '@/lib/client'
import { resetConnectionForTesting } from '@/lib/client/connection'
import { ApiRequestError } from '@/lib/client/http'
import { InstanceLimitsProvider } from '@/lib/components/instance-limits'
import { createDeferred } from '@/lib/testing/deferred'
import { UploadedAttachment } from '@/lib/types/domain/attachment'
import { extractVideoPoster } from '@/lib/utils/extractVideoPoster'
import { resizeImage } from '@/lib/utils/resizeImage'

import { PostBox } from './post-box'
import {
  attach,
  createNoteMock,
  getGallerySettingsMock,
  getMediaAlbumsMock,
  getMediaMock,
  mediaEntity,
  profile,
  renderPostBox,
  resetPostBoxMediaMocks,
  settings,
  updateMediaDetailsMock,
  uploadAttachmentMock,
  uploaded
} from './post-box-media.testUtils'
import { choosePostOption, expectPostOptionsLocked } from './post-box.testUtils'

vi.mock('@/lib/client', () => ({
  createNote: vi.fn(),
  deleteUnpostedMedia: vi.fn().mockResolvedValue(undefined),
  createPoll: vi.fn(),
  deleteUnpostedFitnessFile: vi.fn().mockResolvedValue(true),
  describeMedia: vi.fn(),
  getCustomEmojis: vi.fn().mockResolvedValue([]),
  getDefaultQuotePolicy: vi.fn().mockResolvedValue('public'),
  getPostingDefaults: vi.fn().mockResolvedValue({
    visibility: 'public',
    quotePolicy: 'public',
    language: 'en',
    sensitive: false
  }),
  getGalleryGears: vi.fn(),
  getGallerySettings: vi.fn(),
  getMedia: vi.fn(),
  getMediaAlbums: vi.fn(),
  suggestMediaSubjects: vi.fn(),
  updateMediaDetails: vi.fn(),
  updateNote: vi.fn(),
  uploadAttachment: vi.fn(),
  uploadFitnessFile: vi.fn()
}))

vi.mock('@/lib/utils/extractVideoPoster', () => ({
  extractVideoPoster: vi.fn()
}))

vi.mock('@/lib/utils/resizeImage', () => ({
  resizeImage: vi.fn((file) => Promise.resolve(file))
}))

// A failed request probes the connection, which cannot succeed under test: the
// next test must not start offline (uploads would be deferred).
beforeEach(() => resetConnectionForTesting())

describe('PostBox media details', () => {
  const originalResizeObserver = global.ResizeObserver

  beforeEach(() => {
    resetPostBoxMediaMocks()
  })

  afterEach(() => {
    cleanup()
    global.ResizeObserver = originalResizeObserver
  })

  it('uploads as soon as the file is attached and reads its details', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()

    attach('heron.png')

    await waitFor(() =>
      expect(uploadAttachmentMock).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'heron.png' })
      )
    )
    expect(getGallerySettingsMock).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Uploading…')).toBeInTheDocument()
    expect(getMediaMock).not.toHaveBeenCalled()

    upload.resolve(uploaded('media-heron', 'heron.png'))

    await waitFor(() =>
      expect(getMediaMock).toHaveBeenCalledWith('media-heron')
    )
    await waitFor(() =>
      expect(screen.queryByText('Uploading…')).not.toBeInTheDocument()
    )
    // No description yet: the tile asks for a review.
    expect(screen.getByText('Add alt text')).toBeInTheDocument()
    expect(
      screen.getByText('Select an item to review its details.')
    ).toBeInTheDocument()
  })

  it('lays the attached tiles out as one row that scrolls sideways', async () => {
    renderPostBox()

    attach('heron.png', 'egret.png')

    const row = await screen.findByRole('list', { name: 'Attached media' })
    expect(row).toHaveClass('flex', 'overflow-x-auto', 'no-scrollbar')
    expect(row).not.toHaveClass('grid')
    expect(row).not.toHaveClass('flex-wrap')
    // Room for the Remove button (and its focus outline) outside each tile's
    // top-right corner, which the scroller would otherwise clip; the top
    // padding is also the 12px gap above the row.
    expect(row).toHaveClass('pt-3', 'pr-3', 'scroll-pr-3', 'scroll-pl-16')
    expect(row).toHaveClass('snap-x', 'snap-proximity')
    for (const tile of within(row).getAllByRole('listitem')) {
      expect(tile).toHaveClass('flex-none', 'snap-start')
    }
    // Inset indicator: an outset ring would be clipped by the scroller.
    const tileButtons = row.querySelectorAll('button[data-attachment-tile]')
    expect(tileButtons).toHaveLength(2)
    for (const tile of tileButtons) {
      expect(tile).toHaveClass(
        'focus-visible:outline-2',
        'focus-visible:-outline-offset-2'
      )
    }
  })

  it('keeps one accessible name for the list however many tiles it holds', async () => {
    renderPostBox()

    attach('heron.png')
    expect(
      await screen.findByRole('list', { name: 'Attached media' })
    ).toBeInTheDocument()

    attach('egret.png')
    await waitFor(() =>
      expect(
        within(
          screen.getByRole('list', { name: 'Attached media' })
        ).getAllByRole('listitem')
      ).toHaveLength(2)
    )
  })

  it('offers the status strip arrows once the row overflows', async () => {
    renderPostBox()

    attach('heron.png', 'egret.png', 'kite.png', 'owl.png')

    const row = await screen.findByRole('list', { name: 'Attached media' })
    // jsdom lays nothing out, so the row's geometry is stamped on and a scroll
    // event fired to put it into a measured state.
    const setScroll = (scrollLeft: number) => {
      Object.defineProperty(row, 'scrollLeft', {
        configurable: true,
        value: scrollLeft
      })
      fireEvent.scroll(row)
    }
    Object.defineProperty(row, 'scrollWidth', {
      configurable: true,
      value: 1000
    })
    Object.defineProperty(row, 'clientWidth', {
      configurable: true,
      value: 500
    })

    expect(
      screen.queryByRole('button', { name: 'Next media' })
    ).not.toBeInTheDocument()

    setScroll(0)
    const next = await screen.findByRole('button', { name: 'Next media' })
    const previous = screen.getByRole('button', { name: 'Previous media' })
    expect(next).toHaveAttribute('aria-disabled', 'false')
    expect(previous).toHaveAttribute('aria-disabled', 'true')
    expect(previous).toHaveAttribute('tabindex', '-1')

    setScroll(250)
    await waitFor(() =>
      expect(previous).toHaveAttribute('aria-disabled', 'false')
    )
    expect(next).toHaveAttribute('aria-disabled', 'false')

    setScroll(500)
    await waitFor(() => expect(next).toHaveAttribute('aria-disabled', 'true'))
  })

  it.each([
    ['while it uploads', 'Uploading…', 'pending'],
    ['when its upload fails', 'Upload failed', 'failed'],
    ['when its upload finishes at once', 'Add alt text', 'done']
  ] as const)(
    'scrolls the row to a new tile %s, without moving focus',
    async (_case, tileText, upload) => {
      const scrollTo = vi.fn()
      Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
        configurable: true,
        value: scrollTo
      })
      try {
        renderPostBox()

        attach('heron.png')
        await screen.findByRole('list', { name: 'Attached media' })
        await screen.findByText('Add alt text')
        scrollTo.mockClear()
        const before = document.activeElement

        if (upload === 'pending') {
          uploadAttachmentMock.mockReturnValueOnce(
            createDeferred<UploadedAttachment>().promise
          )
        } else if (upload === 'failed') {
          uploadAttachmentMock.mockRejectedValueOnce(new Error('boom'))
        }
        attach('egret.png')

        expect(await screen.findAllByText(tileText)).not.toHaveLength(0)
        await waitFor(() =>
          expect(scrollTo).toHaveBeenCalledWith(
            expect.objectContaining({ behavior: expect.any(String) })
          )
        )
        expect(document.activeElement).toBe(before)
      } finally {
        delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo
      }
    }
  )

  it('leaves the row where it is when a tile is removed', async () => {
    const scrollTo = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: scrollTo
    })
    try {
      renderPostBox()
      attach('a.png', 'b.png')
      await screen.findAllByText('Add alt text')
      scrollTo.mockClear()

      fireEvent.click(
        screen.getByRole('button', { name: 'Remove media a.png' })
      )

      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Remove media a.png' })
        ).not.toBeInTheDocument()
      )
      expect(scrollTo).not.toHaveBeenCalled()
    } finally {
      delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo
    }
  })

  it('shows the description and detail icons once the server has read them', async () => {
    getMediaMock.mockResolvedValue(
      mediaEntity('media-heron.png', 'A heron', {
        camera: { id: 'cam', name: 'Z9' },
        place: { name: 'Marsh', latitude: 1, longitude: 2, precision: 'area' }
      })
    )
    renderPostBox()

    attach('heron.png')

    expect(await screen.findByText('Edit')).toBeInTheDocument()
    expect(screen.getByText('ALT')).toBeInTheDocument()
    expect(screen.getByLabelText('Has gear')).toBeInTheDocument()
    expect(screen.getByLabelText('Has place')).toBeInTheDocument()
    expect(screen.queryByText('Add alt text')).not.toBeInTheDocument()
  })

  it('makes Post wait for an upload that is still running', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()

    attach('heron.png')
    const post = screen.getByRole('button', { name: 'Post' })
    await waitFor(() => expect(post).toBeEnabled())
    fireEvent.click(post)

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Posting…' })).toBeDisabled()
    )
    expect(createNoteMock).not.toHaveBeenCalled()
    expect(uploadAttachmentMock).toHaveBeenCalledTimes(1)

    upload.resolve(uploaded('media-heron', 'heron.png'))

    await waitFor(() =>
      expect(createNoteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          attachments: [expect.objectContaining({ id: 'media-heron' })]
        })
      )
    )
  })

  it('marks a failed upload, retries it, and blocks submit while it is failed', async () => {
    uploadAttachmentMock.mockRejectedValueOnce(new Error('disk full'))
    {
      renderPostBox()

      attach('heron.png')

      expect(await screen.findByText('Upload failed')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Fail to upload heron.png: disk full'
      )
      expect(createNoteMock).not.toHaveBeenCalled()

      fireEvent.click(
        screen.getByRole('button', { name: 'Retry upload of heron.png' })
      )

      await waitFor(() =>
        expect(screen.queryByText('Upload failed')).not.toBeInTheDocument()
      )
      await waitFor(() =>
        expect(getMediaMock).toHaveBeenCalledWith('media-heron.png')
      )
      expect(uploadAttachmentMock).toHaveBeenCalledTimes(2)
    }
  })

  it('removes an item with its own remove button', async () => {
    renderPostBox()
    attach('a.png', 'b.png')
    await screen.findAllByText('Add alt text')

    fireEvent.click(screen.getByRole('button', { name: 'Remove media a.png' }))

    expect(
      screen.queryByRole('button', { name: 'Remove media a.png' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Remove media b.png' })
    ).toBeInTheDocument()
  })

  it('deletes uploaded media and revokes its previews when a poll replaces it', async () => {
    renderPostBox()
    attach('a.png')
    await screen.findByText('Add alt text')

    await choosePostOption('Poll')

    expect(vi.mocked(deleteUnpostedMedia)).toHaveBeenCalledWith('media-a.png')
    expect(global.URL.revokeObjectURL).toHaveBeenCalledWith('blob:media')
    expect(
      screen.queryByRole('button', { name: 'Remove media a.png' })
    ).not.toBeInTheDocument()
    // Nothing of the old media survives into the next attachment.
    expect(screen.queryByText('Add alt text')).not.toBeInTheDocument()
  })

  it('does not open the details dialog for an item removed while its details loaded', async () => {
    const pendingSettings =
      createDeferred<Awaited<ReturnType<typeof getGallerySettings>>>()
    getGallerySettingsMock.mockReturnValueOnce(pendingSettings.promise)
    renderPostBox()
    attach('a.png')
    const open = await screen.findByRole('button', {
      name: 'Add alt text for a.png'
    })

    fireEvent.click(open)
    fireEvent.click(screen.getByRole('button', { name: 'Remove media a.png' }))
    pendingSettings.resolve(settings())

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not open the details dialog once a submit has started', async () => {
    // The first details read fails, so opening the dialog reads them again.
    const retry = createDeferred<Awaited<ReturnType<typeof getMedia>>>()
    getMediaMock
      .mockRejectedValueOnce(new Error('down'))
      .mockReturnValueOnce(retry.promise)
    const post = createDeferred<Awaited<ReturnType<typeof createNote>>>()
    createNoteMock.mockReturnValueOnce(post.promise)
    renderPostBox()
    attach('a.png')
    const open = await screen.findByRole('button', {
      name: 'Add alt text for a.png'
    })
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'hello' }
    })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
    )

    fireEvent.click(open)
    await waitFor(() => expect(getMediaMock).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(createNoteMock).toHaveBeenCalled())
    retry.resolve(mediaEntity('media-a.png', null))

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    post.resolve({ status: {} as never, attachments: [] })
  })

  it('opens the details dialog when a tile is clicked', async () => {
    renderPostBox()
    attach('a.png', 'b.png')
    await screen.findAllByText('Add alt text')

    fireEvent.click(
      screen.getByRole('button', { name: 'Add alt text for b.png' })
    )

    const dialog = await screen.findByRole('dialog', { name: 'Media details' })
    expect(dialog).toBeInTheDocument()
    expect(screen.getByText('2 of 2')).toBeInTheDocument()
  })

  it('opens the focal point where the server put it for the upload', async () => {
    getMediaMock.mockImplementation(
      async (id) =>
        ({
          ...mediaEntity(id, null),
          meta: { original: {}, focus: { x: 0.4, y: -0.2 } }
        }) as never
    )
    renderPostBox()
    attach('a.png')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add alt text for a.png' })
    )

    await screen.findByRole('dialog', { name: 'Media details' })
    expect(screen.getByTestId('focal-point-target')).toHaveAccessibleName(
      'Focal point, 70% from the left and 60% from the top'
    )
  })

  it('gives the details dialog the signed-in actor, so it offers that actor’s albums', async () => {
    renderPostBox()
    attach('a.png')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add alt text for a.png' })
    )

    const dialog = await screen.findByRole('dialog', { name: 'Media details' })
    expect(
      await within(dialog).findByRole('button', { name: 'Add to album' })
    ).toBeVisible()
    expect(getMediaAlbumsMock).toHaveBeenCalledWith('media-a.png')
  })

  it('keeps the opener enabled during a details refetch and refocuses it on close', async () => {
    getMediaMock.mockRejectedValueOnce(new Error('offline'))
    renderPostBox()
    attach('a.png')
    const tile = await screen.findByRole('button', {
      name: 'Add alt text for a.png'
    })
    await waitFor(() => expect(getMediaMock).toHaveBeenCalledTimes(1))
    const refetch = createDeferred<ReturnType<typeof mediaEntity>>()
    getMediaMock.mockReturnValueOnce(refetch.promise)

    tile.focus()
    fireEvent.click(tile)

    await waitFor(() => expect(getMediaMock).toHaveBeenCalledTimes(2))
    expect(tile).toBeEnabled()
    refetch.resolve(mediaEntity('media-a.png', null))
    await screen.findByRole('dialog', { name: 'Media details' })

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Add alt text for a.png' })
      ).toHaveFocus()
    )
  })

  it('does not refetch details that were already fetched, even when empty', async () => {
    getMediaMock.mockResolvedValue({
      id: 'media-a.png',
      description: null,
      details: null
    } as unknown as Awaited<ReturnType<typeof getMedia>>)
    renderPostBox()
    attach('a.png')
    await waitFor(() => expect(getMediaMock).toHaveBeenCalledTimes(1))

    const open = async () => {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Add alt text for a.png' })
      )
      await screen.findByRole('dialog', { name: 'Media details' })
    }
    await open()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    await open()

    expect(getMediaMock).toHaveBeenCalledTimes(1)
  })

  it('removes the right item by id while another upload is still running', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockImplementation(async (file) =>
      file.name === 'b.png'
        ? upload.promise
        : uploaded(`media-${file.name}`, file.name)
    )
    renderPostBox()
    attach('a.png', 'b.png')
    await screen.findByText('Add alt text')

    fireEvent.click(screen.getByRole('button', { name: 'Remove media a.png' }))
    upload.resolve(uploaded('media-b.png', 'b.png'))
    await screen.findByRole('button', { name: 'Add alt text for b.png' })
    fireEvent.click(screen.getByRole('button', { name: 'Remove media b.png' }))

    expect(
      screen.queryByRole('button', { name: /details of/ })
    ).not.toBeInTheDocument()
  })

  it('does not ask for a description while an item is uploading or has failed', async () => {
    getGallerySettingsMock.mockResolvedValue(
      settings({ allowEmptyDescription: false })
    )
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()
    attach('a.png')

    await screen.findByText('Uploading…')
    expect(
      screen.queryByText(
        'Add a description to every item, or mark it decorative'
      )
    ).not.toBeInTheDocument()

    upload.reject(new Error('disk full'))
    await screen.findByText('Upload failed')
    expect(
      screen.queryByText(
        'Add a description to every item, or mark it decorative'
      )
    ).not.toBeInTheDocument()
  })

  it('saves only the edited fields and shows the description on the tile', async () => {
    renderPostBox()
    attach('a.png')
    await screen.findByText('Add alt text')

    fireEvent.click(
      screen.getByRole('button', { name: 'Add alt text for a.png' })
    )
    await screen.findByRole('dialog')
    fireEvent.change(screen.getByLabelText('Description (alt text)'), {
      target: { value: 'A heron' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))

    await waitFor(() =>
      expect(updateMediaDetailsMock).toHaveBeenCalledWith('media-a.png', {
        description: 'A heron'
      })
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    expect(screen.getByText('ALT')).toBeInTheDocument()
    expect(screen.queryByText('Add alt text')).not.toBeInTheDocument()
  })

  it('keeps a description saved in the dialog when a late details read resolves', async () => {
    const lateRead = createDeferred<ReturnType<typeof mediaEntity>>()
    getMediaMock.mockReturnValueOnce(lateRead.promise)
    renderPostBox()
    attach('a.png', 'b.png')
    // b's details are read; a's read is still pending, so a is not editable.
    await screen.findByRole('button', { name: 'Add alt text for b.png' })

    fireEvent.click(
      screen.getByRole('button', { name: 'Add alt text for b.png' })
    )
    await screen.findByRole('dialog')
    fireEvent.change(screen.getByLabelText('Description (alt text)'), {
      target: { value: 'A heron' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))
    await waitFor(() =>
      expect(updateMediaDetailsMock).toHaveBeenCalledWith('media-b.png', {
        description: 'A heron'
      })
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )

    lateRead.resolve(mediaEntity('media-a.png', 'late'))
    await waitFor(() =>
      expect(
        screen.queryByText('Reading details of a.png')
      ).not.toBeInTheDocument()
    )
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => expect(createNoteMock).toHaveBeenCalled())
    const attachments = createNoteMock.mock.calls[0][0].attachments ?? []
    expect(attachments.find((item) => item.id === 'media-b.png')?.name).toBe(
      'A heron'
    )
    expect(attachments.find((item) => item.id === 'media-a.png')?.name).toBe(
      'late'
    )
  })

  it('leaves items that are still reading details out of the dialog', async () => {
    const lateRead = createDeferred<ReturnType<typeof mediaEntity>>()
    getMediaMock.mockReturnValueOnce(lateRead.promise)
    renderPostBox()
    attach('a.png', 'b.png')
    await screen.findByRole('button', { name: 'Add alt text for b.png' })

    fireEvent.click(
      screen.getByRole('button', { name: 'Add alt text for b.png' })
    )
    await screen.findByRole('dialog')
    expect(screen.getByText('1 of 1')).toBeInTheDocument()
    lateRead.resolve(mediaEntity('media-a.png', 'late'))
  })

  it('drops the revoked blob poster when the server returns no poster', async () => {
    vi.mocked(extractVideoPoster).mockResolvedValueOnce(
      new File(['p'], 'poster.jpg', { type: 'image/jpeg' })
    )
    let blobCount = 0
    global.URL.createObjectURL = vi.fn(() =>
      blobCount++ === 0 ? 'blob:video' : 'blob:poster'
    )
    uploadAttachmentMock.mockResolvedValueOnce(
      uploaded('media-clip.mp4', 'clip.mp4', { mediaType: 'video/mp4' })
    )
    renderPostBox()
    const fileInput = document.querySelector<HTMLInputElement>(
      'input[type="file"][name="file"]'
    )!
    fireEvent.change(fileInput, {
      target: {
        files: [new File(['v'], 'clip.mp4', { type: 'video/mp4' })]
      }
    })

    await screen.findByText('Add alt text')
    expect(uploadAttachmentMock).toHaveBeenCalledWith(
      expect.any(File),
      expect.any(File)
    )
    expect(document.querySelector('[style*="blob:poster"]')).toBeNull()
  })

  it('applies the all-items sections across the composer items', async () => {
    renderPostBox()
    attach('a.png', 'b.png')
    await screen.findAllByText('Add alt text')

    fireEvent.click(
      screen.getByRole('button', { name: 'Add alt text for a.png' })
    )
    await screen.findByRole('dialog')
    fireEvent.change(screen.getByLabelText('Place name'), {
      target: { value: 'Marsh' }
    })
    fireEvent.click(screen.getByLabelText('Use this place for all 2 items'))
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))

    await waitFor(() => expect(updateMediaDetailsMock).toHaveBeenCalledTimes(2))
    expect(updateMediaDetailsMock).toHaveBeenCalledWith('media-a.png', {
      place_name: 'Marsh'
    })
    expect(updateMediaDetailsMock).toHaveBeenCalledWith('media-b.png', {
      place_name: 'Marsh'
    })
  })

  it('blocks Post until every item has a description or is decorative', async () => {
    getGallerySettingsMock.mockResolvedValue(
      settings({ allowEmptyDescription: false })
    )
    renderPostBox()
    attach('a.png')

    const message = await screen.findByText(
      'Add a description to every item, or mark it decorative'
    )
    expect(message).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()

    fireEvent.click(
      screen.getByRole('button', { name: 'Add alt text for a.png' })
    )
    await screen.findByRole('dialog')
    fireEvent.click(
      screen.getByLabelText('Post without a description (decorative image)')
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
    )
    expect(
      screen.queryByText(
        'Add a description to every item, or mark it decorative'
      )
    ).not.toBeInTheDocument()
  })

  it('re-checks descriptions after an in-flight upload settles at Post', async () => {
    getGallerySettingsMock.mockResolvedValue(
      settings({ allowEmptyDescription: false })
    )
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()
    attach('a.png')
    await screen.findByText('Uploading…')

    // Uploading items are not flagged, so Post is clickable mid-upload.
    const post = screen.getByRole('button', { name: 'Post' })
    expect(post).toBeEnabled()
    fireEvent.click(post)
    upload.resolve(uploaded('media-a.png', 'a.png'))

    await screen.findByText(
      'Add a description to every item, or mark it decorative'
    )
    expect(createNoteMock).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()
    )
  })

  it('moves focus to the next tile after Remove, then the previous, then Add media', async () => {
    renderPostBox()
    attach('a.png', 'b.png', 'c.png')
    await screen.findAllByText('Add alt text')

    fireEvent.click(screen.getByRole('button', { name: 'Remove media b.png' }))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Add alt text for c.png' })
      ).toHaveFocus()
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove media c.png' }))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Add alt text for a.png' })
      ).toHaveFocus()
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove media a.png' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Add media/ })).toHaveFocus()
    )
  })

  it('keeps focus on the tile when Retry restarts the upload', async () => {
    uploadAttachmentMock.mockRejectedValueOnce(new Error('disk full'))
    const retry = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(retry.promise)
    renderPostBox()
    attach('heron.png')
    const retryButton = await screen.findByRole('button', {
      name: 'Retry upload of heron.png'
    })
    retryButton.focus()

    fireEvent.click(retryButton)

    await screen.findByText('Uploading…')
    expect(
      screen.getByRole('button', { name: 'Remove media heron.png' })
    ).toHaveFocus()
    retry.resolve(uploaded('media-heron.png', 'heron.png'))
    await screen.findByText('Add alt text')
  })

  it('keeps focus on Remove when an upload swaps the temporary id', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()
    attach('a.png')
    await screen.findByText('Uploading…')

    const remove = screen.getByRole('button', { name: 'Remove media a.png' })
    remove.focus()
    expect(remove).toHaveFocus()

    upload.resolve(uploaded('media-a.png', 'a.png'))
    await screen.findByText('Add alt text')

    const after = screen.getByRole('button', { name: 'Remove media a.png' })
    expect(after).toBe(remove)
    expect(after).toHaveFocus()
  })

  it('does not require descriptions when empty ones are allowed', async () => {
    renderPostBox()
    attach('a.png')
    await screen.findByText('Add alt text')

    expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
    expect(
      screen.queryByText(
        'Add a description to every item, or mark it decorative'
      )
    ).not.toBeInTheDocument()
  })

  it('shows a generic message when the upload error has no message', async () => {
    uploadAttachmentMock.mockRejectedValueOnce(new Error(''))
    renderPostBox()
    attach('heron.png')

    expect(await screen.findByText('Upload failed')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Retry upload of heron.png' })
    ).toBeInTheDocument()
  })

  it('leaves no error behind when an item is removed while its upload fails', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()
    attach('heron.png')
    await screen.findByText('Uploading…')

    fireEvent.click(
      screen.getByRole('button', { name: 'Remove media heron.png' })
    )
    upload.reject(new Error('late failure'))

    await waitFor(() => expect(uploadAttachmentMock).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByText('Upload failed')).not.toBeInTheDocument()
  })

  it('deletes the orphaned media when an item is removed before its upload finishes', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()
    attach('heron.png')
    await screen.findByText('Uploading…')

    fireEvent.click(
      screen.getByRole('button', { name: 'Remove media heron.png' })
    )
    upload.resolve(uploaded('media-heron', 'heron.png'))

    await waitFor(() =>
      expect(vi.mocked(deleteUnpostedMedia)).toHaveBeenCalledWith('media-heron')
    )
    expect(getMediaMock).not.toHaveBeenCalled()
  })

  it('deletes the server media when an uploaded item is removed', async () => {
    renderPostBox()
    attach('a.png')
    await screen.findByText('Add alt text')

    fireEvent.click(screen.getByRole('button', { name: 'Remove media a.png' }))

    expect(vi.mocked(deleteUnpostedMedia)).toHaveBeenCalledWith('media-a.png')
  })

  it('shows Reading details only after the upload, while the details load', async () => {
    const details = createDeferred<ReturnType<typeof mediaEntity>>()
    getMediaMock.mockReturnValueOnce(details.promise)
    renderPostBox()
    attach('heron.png')

    expect(await screen.findByText('Reading details…')).toBeInTheDocument()
    expect(screen.queryByText('Uploading…')).not.toBeInTheDocument()
    details.resolve(mediaEntity('media-heron.png', null))
    await screen.findByText('Add alt text')
  })

  it('names the tile button after its visible status text', async () => {
    renderPostBox()
    attach('a.png')
    const button = await screen.findByRole('button', {
      name: 'Add alt text for a.png'
    })
    // WCAG 2.5.3: the accessible name starts with the visible text.
    expect(button).not.toHaveAttribute('aria-label')
    expect(button.textContent?.trim().startsWith('Add alt text')).toBe(true)
  })

  it('ignores tile controls while a submit is in flight', async () => {
    const post = createDeferred<Awaited<ReturnType<typeof createNote>>>()
    createNoteMock.mockReturnValueOnce(post.promise)
    renderPostBox()
    attach('a.png')
    await screen.findByText('Add alt text')
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'hello' }
    })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
    )

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(createNoteMock).toHaveBeenCalled())

    const remove = screen.getByRole('button', { name: 'Remove media a.png' })
    const open = screen.getByRole('button', { name: 'Add alt text for a.png' })
    expect(remove).toBeDisabled()
    expect(open).toBeDisabled()
    fireEvent.click(remove)
    fireEvent.click(open)
    expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Remove media a.png' })
    ).toBeInTheDocument()

    post.resolve({ status: {} as never, attachments: [] })
  })

  it('ignores a file that finishes processing after the submit has started', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()
    attach('a.png')
    await waitFor(() => expect(uploadAttachmentMock).toHaveBeenCalledTimes(1))

    // b.png is picked before the submit but is still being resized when the
    // submit begins.
    const resize = createDeferred<File>()
    vi.mocked(resizeImage).mockReturnValueOnce(resize.promise)
    attach('b.png')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
    )
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Posting…' })).toBeDisabled()
    )

    resize.resolve(new File(['b.png'], 'b.png', { type: 'image/png' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadAttachmentMock).toHaveBeenCalledTimes(1)
    expect(global.URL.revokeObjectURL).toHaveBeenCalledWith('blob:media')

    upload.resolve(uploaded('media-a.png', 'a.png'))
    await waitFor(() =>
      expect(createNoteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          attachments: [expect.objectContaining({ id: 'media-a.png' })]
        })
      )
    )
    expect(createNoteMock.mock.calls[0][0].attachments).toHaveLength(1)
  })

  it('disables the add media button and ignores picks while posting', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()
    attach('a.png')
    await waitFor(() => expect(uploadAttachmentMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Posting…' })).toBeDisabled()
    )

    expect(screen.getByRole('button', { name: /^Add media/ })).toBeDisabled()
    attach('b.png')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadAttachmentMock).toHaveBeenCalledTimes(1)

    upload.resolve(uploaded('media-a.png', 'a.png'))
    await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(1))
    expect(createNoteMock.mock.calls[0][0].attachments).toHaveLength(1)
  })

  it('deletes uploaded media when the composer unmounts without posting', async () => {
    const { unmount } = renderPostBox()
    attach('a.png')
    await screen.findByText('Add alt text')

    unmount()

    expect(vi.mocked(deleteUnpostedMedia)).toHaveBeenCalledWith('media-a.png')
  })

  it('deletes a late upload result after unmount and sets no state', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    const { unmount } = renderPostBox()
    attach('heron.png')
    await screen.findByText('Uploading…')

    unmount()
    expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()
    upload.resolve(uploaded('media-heron', 'heron.png'))

    await waitFor(() =>
      expect(vi.mocked(deleteUnpostedMedia)).toHaveBeenCalledWith('media-heron')
    )
    expect(getMediaMock).not.toHaveBeenCalled()
  })

  it('disables Post while the gallery settings are loading and fails open if they fail', async () => {
    const pending = createDeferred<ReturnType<typeof settings>>()
    getGallerySettingsMock.mockReturnValueOnce(pending.promise)
    renderPostBox()
    attach('a.png')
    await screen.findByText('Add alt text')

    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()

    pending.reject(new Error('settings down'))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
    )
  })

  it('announces a failed upload and its reason once, in the polite live region', async () => {
    uploadAttachmentMock.mockRejectedValueOnce(new Error('disk full'))
    renderPostBox()
    attach('heron.png')

    expect(await screen.findByText('Upload failed')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Upload of heron.png failed: disk full'
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('announces upload status in a live region', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadAttachmentMock.mockReturnValueOnce(upload.promise)
    renderPostBox()
    attach('heron.png')

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Uploading heron.png'
    )
    upload.resolve(uploaded('media-heron', 'heron.png'))
    await waitFor(() =>
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
    )
  })

  it('does not delete the media of a post when the parent unmounts the composer in onPostCreated', async () => {
    const Host = () => {
      const [open, setOpen] = useState(true)
      return open ? (
        <PostBox
          host="activities.local"
          profile={profile}
          isMediaUploadEnabled
          onDiscardReply={vi.fn()}
          onPostCreated={() => setOpen(false)}
          onPostUpdated={vi.fn()}
          onDiscardEdit={vi.fn()}
        />
      ) : (
        <div>closed</div>
      )
    }
    render(<Host />)
    attach('a.png')
    await screen.findByText('Add alt text')

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await screen.findByText('closed')
    expect(createNoteMock).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()
  })
  describe.each([
    [
      503,
      "Your post was saved but couldn't be sent yet. Press Post again to retry."
    ],
    [409, 'Your post is still being sent. Please wait a moment.']
  ])('when the server kept the post (%i)', (status, message) => {
    const failWith = async () => {
      createNoteMock.mockRejectedValueOnce(
        new ApiRequestError('retry with the same Idempotency-Key', status)
      )
      const view = renderPostBox()
      attach('a.png')
      await screen.findByText('Add alt text')
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      // A lock shows only its own status line, never an Alert.
      expect(await screen.findByText(/Editing is locked/)).toHaveTextContent(
        message
      )
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      return view
    }

    it('shows the retry message', async () => {
      await failWith()
    })

    it('locks the fitness draft and retries the same file under the same key', async () => {
      vi.mocked(uploadFitnessFile).mockResolvedValueOnce({
        id: 'fitness-1'
      } as never)
      createNoteMock.mockRejectedValueOnce(
        new ApiRequestError('retry with the same Idempotency-Key', status)
      )
      const { container } = renderPostBox()
      fireEvent.change(
        container.querySelector(
          'input[type="file"][accept=".fit,.gpx,.tcx"]'
        ) as HTMLInputElement,
        { target: { files: [new File(['data'], 'run.gpx')] } }
      )
      fireEvent.change(screen.getByPlaceholderText('What is on your mind?'), {
        target: { value: 'Morning run' }
      })
      fireEvent.click(await screen.findByRole('button', { name: 'Post' }))
      await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(1))
      expect(await screen.findByText(/Editing is locked/)).toHaveTextContent(
        message
      )

      expect(screen.getByText(/Editing is locked/)).toHaveTextContent(message)
      expect(
        screen.getByPlaceholderText('What is on your mind?')
      ).toHaveAttribute('readonly')
      expect(
        screen.getByRole('button', { name: 'Remove selected fitness file' })
      ).toBeDisabled()
      await expectPostOptionsLocked()
      expect(vi.mocked(deleteUnpostedFitnessFile)).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(2))
      const [first, retry] = createNoteMock.mock.calls.map(([call]) => call)
      expect(retry.idempotencyKey).toBe(first.idempotencyKey)
      expect(retry).toMatchObject({
        message: 'Morning run',
        fitnessFileId: 'fitness-1'
      })
      expect(vi.mocked(uploadFitnessFile)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(deleteUnpostedFitnessFile)).not.toHaveBeenCalled()

      // A success unlocks and clears the composer.
      await waitFor(() =>
        expect(screen.queryByText('run.gpx')).not.toBeInTheDocument()
      )
      expect(screen.queryByText(/Editing is locked/)).not.toBeInTheDocument()
      expect(
        screen.getByPlaceholderText('What is on your mind?')
      ).not.toHaveAttribute('readonly')
      await expectPostOptionsLocked(false)
    })

    it('does not delete the kept media on unmount', async () => {
      const { unmount } = await failWith()
      unmount()
      expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()
    })

    it('locks the media draft and retries the same attachment under the same key', async () => {
      await failWith()

      expect(screen.getByText(/Editing is locked/)).toHaveTextContent(message)
      expect(
        screen.getByRole('button', { name: 'Remove media a.png' })
      ).toBeDisabled()
      await expectPostOptionsLocked()
      expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(2))
      const [first, retry] = createNoteMock.mock.calls.map(([call]) => call)
      expect(retry.idempotencyKey).toBe(first.idempotencyKey)
      expect(retry.attachments).toEqual(first.attachments)

      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Remove media a.png' })
        ).not.toBeInTheDocument()
      )
      expect(screen.queryByText(/Editing is locked/)).not.toBeInTheDocument()
      await expectPostOptionsLocked(false)
    })
  })

  describe('re-targeting a locked draft', () => {
    const retarget = (view: ReturnType<typeof renderPostBox>) =>
      view.rerender(
        <PostBox
          host="activities.local"
          profile={profile}
          isMediaUploadEnabled
          replyStatus={
            {
              id: 'https://activities.local/users/llun/statuses/1',
              type: 'Note',
              actorId: 'https://activities.local/users/llun',
              actor: null,
              text: 'hi',
              to: [],
              cc: [],
              attachments: [],
              tags: []
            } as never
          }
          onDiscardReply={vi.fn()}
          onPostCreated={vi.fn()}
          onPostUpdated={vi.fn()}
          onDiscardEdit={vi.fn()}
        />
      )

    it('does not delete the media a kept post uses', async () => {
      createNoteMock.mockRejectedValueOnce(new ApiRequestError('kept', 503))
      const view = renderPostBox()
      attach('a.png')
      await screen.findByText('Add alt text')
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await screen.findByText(/Editing is locked/)

      retarget(view)

      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Remove media a.png' })
        ).not.toBeInTheDocument()
      )
      expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()
    })

    it('does not delete the fitness file a kept post uses', async () => {
      vi.mocked(uploadFitnessFile).mockResolvedValueOnce({
        id: 'fitness-1'
      } as never)
      createNoteMock.mockRejectedValueOnce(new ApiRequestError('kept', 503))
      const view = renderPostBox()
      fireEvent.change(
        view.container.querySelector(
          'input[type="file"][accept=".fit,.gpx,.tcx"]'
        ) as HTMLInputElement,
        { target: { files: [new File(['data'], 'run.gpx')] } }
      )
      fireEvent.change(screen.getByPlaceholderText('What is on your mind?'), {
        target: { value: 'Morning run' }
      })
      fireEvent.click(await screen.findByRole('button', { name: 'Post' }))
      await screen.findByText(/Editing is locked/)

      retarget(view)

      await waitFor(() =>
        expect(screen.queryByText('run.gpx')).not.toBeInTheDocument()
      )
      expect(vi.mocked(deleteUnpostedFitnessFile)).not.toHaveBeenCalled()
    })
  })

  it.each([
    ['500', new ApiRequestError('Server exploded', 500), 'Server exploded'],
    ['plain Error', new Error('offline'), 'offline']
  ])('still discards media after a %s failure', async (_n, err, message) => {
    createNoteMock.mockRejectedValueOnce(err)
    const { unmount } = renderPostBox()
    attach('a.png')
    await screen.findByText('Add alt text')
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    unmount()
    expect(vi.mocked(deleteUnpostedMedia)).toHaveBeenCalledTimes(1)
  })

  describe('photos from Gallery (initialMedia)', () => {
    const prefilled = [
      {
        type: 'upload' as const,
        id: '7',
        mediaType: 'image/jpeg',
        url: 'https://activities.local/api/v1/files/seven.jpg',
        width: 640,
        height: 480,
        name: 'A heron'
      },
      {
        type: 'upload' as const,
        id: '8',
        mediaType: 'image/jpeg',
        url: 'https://activities.local/api/v1/files/eight.jpg',
        width: 640,
        height: 480
      }
    ]

    // StrictMode runs the mount effects twice, as `yarn dev` does: the photos
    // must survive that.
    const renderWith = (initialMedia = prefilled, maxAttachments?: number) =>
      render(
        <StrictMode>
          <InstanceLimitsProvider maxMediaAttachments={maxAttachments}>
            <PostBox
              host="activities.local"
              profile={profile}
              isMediaUploadEnabled
              initialMedia={initialMedia}
              onDiscardReply={vi.fn()}
              onPostCreated={vi.fn()}
              onPostUpdated={vi.fn()}
              onDiscardEdit={vi.fn()}
            />
          </InstanceLimitsProvider>
        </StrictMode>
      )

    const withProfile = (nextProfile: typeof profile) => (
      <StrictMode>
        <InstanceLimitsProvider>
          <PostBox
            host="activities.local"
            profile={nextProfile}
            isMediaUploadEnabled
            initialMedia={prefilled}
            onDiscardReply={vi.fn()}
            onPostCreated={vi.fn()}
            onPostUpdated={vi.fn()}
            onDiscardEdit={vi.fn()}
          />
        </InstanceLimitsProvider>
      </StrictMode>
    )

    // The same actor in a new object (a refreshed bootstrap) is not a new
    // target: the composer is left as it is, photos and their loaded details
    // included, rather than re-seeded.
    it('keeps the photos when the profile changes identity', async () => {
      const { rerender } = render(withProfile(profile))
      await screen.findByRole('button', { name: 'Remove media A heron' })
      // Let the photos' details load first, so only the rerender can change them.
      await waitFor(() => expect(getMediaMock).toHaveBeenCalled())
      await new Promise((resolve) => setTimeout(resolve, 50))
      const before = screen
        .getAllByRole('button', { name: /^Remove media/ })
        .map((button) => button.getAttribute('aria-label'))

      rerender(withProfile({ ...profile }))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(
        screen
          .getAllByRole('button', { name: /^Remove media/ })
          .map((button) => button.getAttribute('aria-label'))
      ).toEqual(before)
      expect(before).toHaveLength(2)
      expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()
    })

    it('does not bring back a photo the author removed when the profile changes', async () => {
      const { rerender } = render(withProfile(profile))
      fireEvent.click(
        await screen.findByRole('button', { name: 'Remove media 2' })
      )
      expect(
        screen.queryByRole('button', { name: 'Remove media 2' })
      ).not.toBeInTheDocument()

      rerender(withProfile({ ...profile }))

      expect(
        screen.queryByRole('button', { name: 'Remove media 2' })
      ).not.toBeInTheDocument()
    })

    it('opens with the photos attached, reads their details and allows posting', async () => {
      renderWith()

      expect(
        await screen.findByRole('button', { name: 'Remove media A heron' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Remove media 2' })
      ).toBeInTheDocument()
      expect(uploadAttachmentMock).not.toHaveBeenCalled()
      await waitFor(() =>
        expect(new Set(getMediaMock.mock.calls.map(([id]) => id))).toEqual(
          new Set(['7', '8'])
        )
      )
      expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
    })

    it('posts the photos by their media ids, with the alt text they have', async () => {
      getMediaMock.mockImplementation(async (id) =>
        mediaEntity(id, id === '7' ? 'A heron' : null)
      )
      renderWith()
      await screen.findByRole('button', { name: 'Remove media A heron' })

      fireEvent.click(screen.getByRole('button', { name: 'Post' }))

      await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(1))
      expect(
        createNoteMock.mock.calls[0][0].attachments?.map((a) => [a.id, a.name])
      ).toEqual([
        ['7', 'A heron'],
        ['8', '']
      ])
    })

    it('keeps no more than the instance allows', async () => {
      renderWith(prefilled, 1)

      expect(
        await screen.findByRole('button', { name: 'Remove media A heron' })
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Remove media 2' })
      ).not.toBeInTheDocument()
    })

    it('never deletes the photos: they are in the owner’s gallery', async () => {
      const { unmount } = renderWith()
      fireEvent.click(
        await screen.findByRole('button', { name: 'Remove media A heron' })
      )
      expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()

      unmount()

      expect(vi.mocked(deleteUnpostedMedia)).not.toHaveBeenCalled()
    })

    it('does not seed a reply', async () => {
      render(
        <PostBox
          host="activities.local"
          profile={profile}
          isMediaUploadEnabled
          initialMedia={prefilled}
          replyStatus={
            {
              id: 'https://activities.local/users/llun/statuses/1',
              type: 'Note',
              actorId: 'https://activities.local/users/llun',
              actor: null,
              text: 'hi',
              to: [],
              cc: [],
              attachments: [],
              tags: []
            } as never
          }
          onDiscardReply={vi.fn()}
          onPostCreated={vi.fn()}
          onPostUpdated={vi.fn()}
          onDiscardEdit={vi.fn()}
        />
      )

      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(
        screen.queryByRole('button', { name: 'Remove media A heron' })
      ).not.toBeInTheDocument()
    })
  })
})
