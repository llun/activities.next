/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react'

import { createPoll, searchAccounts, uploadFitnessFile } from '@/lib/client'
import { resetConnectionForTesting } from '@/lib/client/connection'
import { ApiRequestError, DRAFT_LOCKED_NOTICE } from '@/lib/client/http'
import { DEFAULT_INSTANCE_LIMITS } from '@/lib/components/instance-limits'
import { createDeferred } from '@/lib/testing/deferred'
import { resizeImage } from '@/lib/utils/resizeImage'

import { PostBox } from './post-box'
import {
  attach,
  createNoteMock,
  profile,
  renderPostBox,
  resetPostBoxMediaMocks,
  uploadAttachmentMock
} from './post-box-media.testUtils'
import { choosePostOption } from './post-box.testUtils'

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
  searchAccounts: vi.fn(),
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

const file = (name: string, type = 'image/png') =>
  new File([name], name, { type })

const textBox = () => screen.getByRole('textbox', { name: /what|post/i })

const paste = (files: File[], text = '') =>
  fireEvent.paste(textBox(), {
    clipboardData: {
      files,
      getData: (type: string) => (type === 'text/plain' ? text : '')
    }
  })

const drop = (files: File[]) =>
  fireEvent.drop(textBox(), { dataTransfer: { files, types: ['Files'] } })

const removeButtons = () =>
  screen.queryAllByRole('button', {
    name: /^Remove (photo|image|heron|egret)/i
  })

describe('PostBox pasted and dropped files', () => {
  beforeEach(() => {
    resetConnectionForTesting()
    resetPostBoxMediaMocks()
  })
  afterEach(cleanup)

  it.each([
    ['pasted', paste],
    ['dropped', drop]
  ])('adds a %s photo as the file button does', async (_, add) => {
    renderPostBox()
    // Handled here: nothing is pasted as text, nor opened by the browser.
    expect(add([file('heron.png')])).toBe(false)
    await waitFor(() =>
      expect(uploadAttachmentMock).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'heron.png' })
      )
    )
    expect(
      await screen.findByRole('button', { name: /^Add media \(1\// })
    ).toBeInTheDocument()

    // The same checks: a file already there, and one of a type not taken.
    add([file('heron.png')])
    expect(
      await screen.findByText('Some files are already selected')
    ).toBeInTheDocument()
    add([file('notes.zip', 'application/zip')])
    expect(await screen.findByText(/notes\.zip/)).toBeInTheDocument()
    expect(uploadAttachmentMock).toHaveBeenCalledTimes(1)
  })

  it('leaves a paste of text alone, with or without a picture of it', () => {
    renderPostBox()
    expect(paste([], 'Hello')).toBe(true)
    expect(paste([file('image.png')], 'Total\t12')).toBe(true)
    expect(uploadAttachmentMock).not.toHaveBeenCalled()
  })

  it('says when there is no room for a pasted photo', async () => {
    const cap = DEFAULT_INSTANCE_LIMITS.maxMediaAttachments
    renderPostBox()
    attach(...Array.from({ length: cap }, (_, index) => `photo-${index}.png`))
    await screen.findByRole('button', { name: `Add media (${cap}/${cap})` })
    paste([file('one-more.png')])
    expect(
      await screen.findByText(`No room for more media (${cap}/${cap})`)
    ).toBeInTheDocument()
    expect(uploadAttachmentMock).toHaveBeenCalledTimes(cap)
  })

  it('takes no files while the post is locked, like the button', async () => {
    createNoteMock.mockRejectedValue(
      new ApiRequestError(DRAFT_LOCKED_NOTICE, 409)
    )
    renderPostBox()
    fireEvent.change(textBox(), { target: { value: 'Hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Add media/ })).toBeDisabled()
    )
    paste([file('heron.png')])
    drop([file('egret.png')])
    await new Promise((done) => setTimeout(done, 50))
    expect(uploadAttachmentMock).not.toHaveBeenCalled()
    expect(removeButtons()).toHaveLength(0)
  })

  it('hands a dropped workout file to Fitness file, and the photo to media', async () => {
    renderPostBox()
    drop([file('run.gpx', 'application/gpx+xml'), file('heron.png')])
    expect(await screen.findByText(/run\.gpx/)).toBeInTheDocument()
    await waitFor(() => expect(uploadAttachmentMock).toHaveBeenCalledTimes(1))
    expect(uploadAttachmentMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'heron.png' })
    )
    // Uploaded with the post, as a picked one is.
    expect(vi.mocked(uploadFitnessFile)).not.toHaveBeenCalled()
  })

  it('tells what a workout pushed out along with what did not fit', async () => {
    const cap = DEFAULT_INSTANCE_LIMITS.maxMediaAttachments
    renderPostBox()
    attach(...Array.from({ length: cap }, (_, index) => `photo-${index}.png`))
    await screen.findByRole('button', { name: `Add media (${cap}/${cap})` })
    drop([file('one-more.png'), file('run.gpx', 'application/gpx+xml')])
    expect(
      await screen.findByText(
        `A workout leaves room for ${cap - 1} attachments; the extra 1 was removed. No room for more media (${cap - 1}/${cap - 1})`
      )
    ).toBeInTheDocument()
    expect(screen.getByText(/run\.gpx/)).toBeInTheDocument()
  })

  describe('a send right after a paste', () => {
    const pasteSlowly = (name = 'heron.png') => {
      const resize = createDeferred<File>()
      vi.mocked(resizeImage).mockReturnValueOnce(resize.promise)
      paste([file(name)])
      return resize
    }
    const write = (value: string) =>
      fireEvent.change(textBox(), { target: { value } })
    const settle = () => act(() => new Promise((done) => setTimeout(done, 30)))

    it.each([
      [
        'Post',
        () => fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      ],
      [
        'Ctrl+Enter',
        () =>
          fireEvent.keyDown(textBox(), {
            key: 'Enter',
            code: 'Enter',
            ctrlKey: true
          })
      ]
    ])('waits for the photo with %s', async (_, send) => {
      renderPostBox()
      write('A heron')
      const resize = pasteSlowly()
      send()
      // Pressed again while it waits: still one post.
      fireEvent.keyDown(textBox(), {
        key: 'Enter',
        code: 'Enter',
        ctrlKey: true
      })
      expect(
        await screen.findByRole('button', { name: 'Posting…' })
      ).toBeDisabled()
      await settle()
      expect(createNoteMock).not.toHaveBeenCalled()

      resize.resolve(file('heron.png'))
      await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(1))
      expect(createNoteMock.mock.calls[0][0]).toMatchObject({
        message: 'A heron',
        attachments: [{ id: 'media-heron.png' }]
      })
    })

    it('does not send when the photo turns out to be refused', async () => {
      renderPostBox()
      write('A heron')
      const resize = pasteSlowly()
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await screen.findByRole('button', { name: 'Posting…' })
      resize.reject(new Error('broken'))
      expect(
        await screen.findByText('heron.png could not be read')
      ).toBeInTheDocument()
      await settle()
      expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
      expect(createNoteMock).not.toHaveBeenCalled()
    })

    it('does not send without the poll the photo replaced', async () => {
      renderPostBox()
      write('Which bird?')
      await choosePostOption('Poll')
      const resize = pasteSlowly()
      fireEvent.click(await screen.findByRole('button', { name: 'Post' }))
      await screen.findByRole('button', { name: 'Posting…' })
      resize.resolve(file('heron.png'))
      await screen.findByRole('button', { name: /^Add media \(1\// })
      await settle()
      expect(await screen.findByRole('button', { name: 'Post' })).toBeEnabled()
      expect(createNoteMock).not.toHaveBeenCalled()
      expect(vi.mocked(createPoll)).not.toHaveBeenCalled()
    })
  })

  it('names a photo that another paste left no room for', async () => {
    const cap = DEFAULT_INSTANCE_LIMITS.maxMediaAttachments
    renderPostBox()
    attach(
      ...Array.from({ length: cap - 1 }, (_, index) => `photo-${index}.png`)
    )
    await screen.findByRole('button', { name: `Add media (${cap - 1}/${cap})` })
    paste([file('heron.png')])
    paste([file('egret.png')])
    expect(
      await screen.findByText(
        `egret.png was left out: there is room for ${cap} attachments`
      )
    ).toBeInTheDocument()
  })

  it('shows where to drop while a file is held over the post', () => {
    renderPostBox()
    const held = { dataTransfer: { files: [], types: ['Files'] } }
    fireEvent.dragEnter(textBox(), held)
    expect(screen.getByTestId('composer-drop')).toHaveTextContent(
      'Drop to add to your post'
    )
    fireEvent.dragLeave(textBox(), held)
    expect(screen.queryByTestId('composer-drop')).not.toBeInTheDocument()
  })
})

describe('PostBox people suggestions', () => {
  beforeAll(async () => {
    await import('@/lib/components/mention-suggestions/MentionSuggestions')
  })
  beforeEach(() => {
    resetConnectionForTesting()
    resetPostBoxMediaMocks()
  })
  afterEach(cleanup)

  it('closes the list when its host hides the composer', async () => {
    vi.mocked(searchAccounts).mockResolvedValue([
      {
        id: '1',
        acct: 'owl@far.test',
        username: 'owl',
        display_name: 'Owl'
      } as Awaited<ReturnType<typeof searchAccounts>>[number]
    ])
    const composer = (isVisible: boolean) => (
      <PostBox
        host="activities.local"
        profile={profile}
        onDiscardReply={vi.fn()}
        onPostCreated={vi.fn()}
        onPostUpdated={vi.fn()}
        onDiscardEdit={vi.fn()}
        isVisible={isVisible}
      />
    )
    const { rerender } = render(composer(true))
    act(() => textBox().focus())
    fireEvent.input(textBox(), { target: { value: 'Hi @ow' } })
    await screen.findByRole('option', { name: /Owl/ })
    rerender(composer(false))
    await waitFor(() =>
      expect(screen.queryByRole('option')).not.toBeInTheDocument()
    )
  })

  it('puts the picked handle in the post that is sent', async () => {
    vi.mocked(searchAccounts).mockResolvedValue([
      {
        id: '1',
        acct: 'owl@far.test',
        username: 'owl',
        display_name: 'Owl'
      } as Awaited<ReturnType<typeof searchAccounts>>[number]
    ])
    renderPostBox()
    const text = textBox()
    act(() => text.focus())
    fireEvent.input(text, { target: { value: 'Hi @ow' } })
    await screen.findByRole('option', { name: /Owl/ })
    fireEvent.keyDown(text, { key: 'Enter', code: 'Enter' })
    expect(text).toHaveValue('Hi @owl@far.test ')

    fireEvent.keyDown(text, { key: 'Enter', code: 'Enter', ctrlKey: true })
    await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(1))
    expect(createNoteMock.mock.calls[0][0].message).toContain('@owl@far.test')
  })
})
