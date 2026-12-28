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
import { IDBFactory } from 'fake-indexeddb'
import { type ReactNode, useState } from 'react'

import {
  createNote,
  deleteUnpostedMedia,
  searchAccounts,
  updateMediaDetails,
  uploadAttachment
} from '@/lib/client'
import { resetConnectionForTesting } from '@/lib/client/connection'
import {
  listDrafts,
  resetDraftsChannelForTesting,
  resetDraftsDbForTesting,
  setDraftsIndexedDBFactory
} from '@/lib/client/drafts'
import { ApiRequestError } from '@/lib/client/http'
import { DraftsProvider } from '@/lib/components/drafts/DraftsProvider'
import { InstanceLimitsProvider } from '@/lib/components/instance-limits'
import {
  mediaEntity,
  profile,
  resetPostBoxMediaMocks,
  uploaded
} from '@/lib/components/post-box/post-box-media.testUtils'
import { createDeferred } from '@/lib/testing/deferred'
import { installFakeBroadcastChannel } from '@/lib/testing/fakeBroadcastChannel'
import type { UploadedAttachment } from '@/lib/types/domain/attachment'
import { type StatusNote, StatusType } from '@/lib/types/domain/status'
import { resizeImage } from '@/lib/utils/resizeImage'

import { StatusReplyBox } from './status-reply-box'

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
  searchAccounts: vi.fn(),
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

const uploadMock = vi.mocked(uploadAttachment)
const updateMock = vi.mocked(updateMediaDetails)

const replyStatus = {
  id: 'https://activities.local/users/llun/statuses/post-1',
  actorId: profile.id,
  actor: profile,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: 1,
  updatedAt: 1,
  type: StatusType.enum.Note,
  url: 'https://activities.local/@llun/post-1',
  text: 'Original status',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: []
} as StatusNote

const renderBox = () =>
  render(
    <StatusReplyBox
      profile={profile}
      replyStatus={replyStatus}
      isMediaUploadEnabled
      onCancel={vi.fn()}
      onPostCreated={vi.fn()}
    />
  )

const photo = (name: string) => new File([name], name, { type: 'image/png' })
const attach = (...names: string[]) =>
  fireEvent.change(
    document.querySelector<HTMLInputElement>('input[type="file"]')!,
    { target: { files: names.map(photo) } }
  )
const describeButton = (name: string) => screen.findByRole('button', { name })

describe('StatusReplyBox media', () => {
  beforeAll(async () => {
    await import('./reply-media-details')
    await import('@/lib/components/mention-suggestions/MentionSuggestions')
  })

  beforeEach(() => {
    installFakeBroadcastChannel()
    resetConnectionForTesting()
    resetPostBoxMediaMocks()
  })
  afterEach(() => {
    cleanup()
    resetDraftsChannelForTesting()
    setDraftsIndexedDBFactory(null)
    resetDraftsDbForTesting()
  })

  it('describes a photo, and sends the reply with that very photo', async () => {
    renderBox()
    attach('heron.png')
    fireEvent.click(await describeButton('Add alt text to photo 1'))

    fireEvent.change(await screen.findByLabelText('Description (alt text)'), {
      target: { value: 'A heron at the weir' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))

    // Saved on the media itself: that is where the sent post reads it from.
    await waitFor(() =>
      expect(updateMock).toHaveBeenCalledWith(
        'media-heron.png',
        expect.objectContaining({ description: 'A heron at the weir' })
      )
    )
    const tile = await describeButton('Edit alt text of photo 1')
    expect(tile).toHaveAccessibleDescription('A heron at the weir')
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(createNote).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createNote).mock.calls[0][0].attachments).toEqual([
      expect.objectContaining({
        id: 'media-heron.png',
        name: 'A heron at the weir'
      })
    ])
    expect(uploadMock).toHaveBeenCalledTimes(1)
  })

  it('shows the description again when the photo is reopened', async () => {
    renderBox()
    attach('heron.png')
    fireEvent.click(await describeButton('Add alt text to photo 1'))
    fireEvent.change(await screen.findByLabelText('Description (alt text)'), {
      target: { value: 'A heron' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))
    fireEvent.click(await describeButton('Edit alt text of photo 1'))
    await waitFor(() =>
      expect(screen.getByLabelText('Description (alt text)')).toHaveValue(
        'A heron'
      )
    )
    expect(uploadMock).toHaveBeenCalledTimes(1)
  })

  it('uploads once when the reply is sent while a description waits', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadMock.mockReturnValueOnce(upload.promise)
    renderBox()
    attach('heron.png')
    fireEvent.click(await describeButton('Add alt text to photo 1'))
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await act(async () => upload.resolve(uploaded('media-heron', 'heron.png')))
    await waitFor(() => expect(createNote).toHaveBeenCalledTimes(1))
    expect(uploadMock).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createNote).mock.calls[0][0].attachments).toEqual([
      expect.objectContaining({ id: 'media-heron' })
    ])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('says when the photo cannot be uploaded, and lets it be tried again', async () => {
    uploadMock.mockRejectedValueOnce(new Error('no'))
    renderBox()
    attach('heron.png')
    fireEvent.click(await describeButton('Add alt text to photo 1'))
    expect(
      await screen.findByText('Fail to upload heron.png')
    ).toBeInTheDocument()
    fireEvent.click(await describeButton('Add alt text to photo 1'))
    expect(
      await screen.findByLabelText('Description (alt text)')
    ).toBeInTheDocument()
    expect(screen.queryByText('Fail to upload heron.png')).toBeNull()
  })

  it('deletes an uploaded photo that is removed, before or after it arrives', async () => {
    const upload = createDeferred<UploadedAttachment>()
    uploadMock.mockReturnValueOnce(upload.promise)
    renderBox()
    attach('heron.png')
    fireEvent.click(await describeButton('Add alt text to photo 1'))
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo 1' }))
    await act(async () => upload.resolve(uploaded('media-late', 'heron.png')))
    await waitFor(() =>
      expect(deleteUnpostedMedia).toHaveBeenCalledWith('media-late')
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    attach('egret.png')
    fireEvent.click(await describeButton('Add alt text to photo 1'))
    await screen.findByLabelText('Description (alt text)')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(await describeButton('Remove photo 1'))
    await waitFor(() =>
      expect(deleteUnpostedMedia).toHaveBeenCalledWith('media-egret.png')
    )
  })

  it('opens with the description the server already made', async () => {
    const { getMedia } = await import('@/lib/client')
    vi.mocked(getMedia).mockResolvedValue(mediaEntity('m', 'A grey bird'))
    renderBox()
    attach('heron.png')
    fireEvent.click(await describeButton('Add alt text to photo 1'))
    expect(await screen.findByLabelText('Description (alt text)')).toHaveValue(
      'A grey bird'
    )
  })

  it('takes pasted and dropped photos like its file button', async () => {
    renderBox()
    const text = screen.getByLabelText('Your reply')
    expect(
      fireEvent.paste(text, {
        clipboardData: { files: [photo('heron.png')], getData: () => '' }
      })
    ).toBe(false)
    await screen.findByRole('button', { name: /^Add media \(1\// })
    fireEvent.drop(text, {
      dataTransfer: { files: [photo('egret.png')], types: ['Files'] }
    })
    await screen.findByRole('button', { name: /^Add media \(2\// })
    fireEvent.drop(text, {
      dataTransfer: { files: [photo('egret.png')], types: ['Files'] }
    })
    expect(
      await screen.findByText('Some files are already selected')
    ).toBeInTheDocument()
  })

  // Describes a photo with nothing to say, so it is on the server.
  const upload = async (photoNumber = 1) => {
    fireEvent.click(
      await describeButton(`Add alt text to photo ${photoNumber}`)
    )
    await screen.findByLabelText('Description (alt text)')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
  }

  const box = (onCancel: () => void = vi.fn()) => (
    <StatusReplyBox
      profile={profile}
      replyStatus={replyStatus}
      isMediaUploadEnabled
      onCancel={onCancel}
      onPostCreated={vi.fn()}
    />
  )
  const withDrafts = (children: ReactNode) => (
    <DraftsProvider accountId="account-1" actorId={profile.id}>
      {children}
    </DraftsProvider>
  )
  const pastAutosave = () =>
    act(() => new Promise<void>((done) => setTimeout(done, 1200)))

  it.each([
    ['without drafts', false],
    ['with a stored draft', true]
  ])(
    'keeps a described photo while the reply is being sent, %s',
    async (_, drafts) => {
      setDraftsIndexedDBFactory(new IDBFactory())
      const send = createDeferred<Awaited<ReturnType<typeof createNote>>>()
      vi.mocked(createNote).mockReturnValueOnce(send.promise)
      render(drafts ? withDrafts(box()) : box())
      attach('heron.png')
      await upload()
      if (drafts) await screen.findByText('Kept on this device')

      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await waitFor(() => expect(createNote).toHaveBeenCalledTimes(1))
      const remove = screen.getByRole('button', { name: 'Remove photo 1' })
      fireEvent.click(remove)
      await pastAutosave()
      expect(deleteUnpostedMedia).not.toHaveBeenCalled()
      expect(remove).toBeInTheDocument()
      expect(remove).toBeDisabled()
      await act(async () => send.reject(new ApiRequestError('no', 400)))
    }
  )

  it('leaves the description being written open when another photo is ready', async () => {
    const second = createDeferred<UploadedAttachment>()
    uploadMock.mockImplementation((file) =>
      file.name === 'egret.png'
        ? second.promise
        : Promise.resolve(uploaded('media-heron', 'heron.png'))
    )
    renderBox()
    attach('heron.png', 'egret.png')
    fireEvent.click(await describeButton('Add alt text to photo 2'))
    fireEvent.click(await describeButton('Add alt text to photo 1'))
    fireEvent.change(await screen.findByLabelText('Description (alt text)'), {
      target: { value: 'Half a sentence' }
    })
    await act(async () => second.resolve(uploaded('media-egret', 'egret.png')))
    await act(() => new Promise<void>((done) => setTimeout(done, 50)))
    expect(screen.getByLabelText('Description (alt text)')).toHaveValue(
      'Half a sentence'
    )
  })

  describe('closing the reply', () => {
    const Closable = () => {
      const [open, setOpen] = useState(true)
      return open ? box(() => setOpen(false)) : null
    }
    const cancel = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    it('deletes the uploaded photos when no draft keeps them', async () => {
      render(<Closable />)
      attach('heron.png')
      await upload()
      cancel()
      await waitFor(() =>
        expect(deleteUnpostedMedia).toHaveBeenCalledWith('media-heron.png')
      )
    })

    it('leaves them to the draft that keeps them', async () => {
      setDraftsIndexedDBFactory(new IDBFactory())
      render(withDrafts(<Closable />))
      attach('heron.png')
      await upload()
      await screen.findByText('Kept on this device')
      cancel()
      await screen.findByText(/Saved to Drafts/)
      expect(await listDrafts({ actorId: profile.id })).toHaveLength(1)
      expect(deleteUnpostedMedia).not.toHaveBeenCalled()
    })

    it('leaves them to the reply the server kept', async () => {
      vi.mocked(createNote).mockRejectedValueOnce(
        new ApiRequestError('kept', 503)
      )
      render(<Closable />)
      attach('heron.png')
      await upload()
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await waitFor(() =>
        expect(screen.getByLabelText('Your reply')).toHaveAttribute('readonly')
      )
      cancel()
      await act(() => new Promise<void>((done) => setTimeout(done, 50)))
      expect(deleteUnpostedMedia).not.toHaveBeenCalled()
    })
  })

  describe('a send right after a paste', () => {
    const paste = (name: string) =>
      fireEvent.paste(screen.getByLabelText('Your reply'), {
        clipboardData: { files: [photo(name)], getData: () => '' }
      })
    const settle = () =>
      act(() => new Promise<void>((done) => setTimeout(done, 30)))

    it.each([
      [
        'Post',
        () => fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      ],
      [
        'Ctrl+Enter',
        () =>
          fireEvent.keyDown(screen.getByLabelText('Your reply'), {
            key: 'Enter',
            code: 'Enter',
            ctrlKey: true
          })
      ]
    ])('waits for the photo with %s', async (_, send) => {
      const resize = createDeferred<File>()
      vi.mocked(resizeImage).mockReturnValueOnce(resize.promise)
      renderBox()
      fireEvent.change(screen.getByLabelText('Your reply'), {
        target: { value: 'A heron' }
      })
      paste('heron.png')
      send()
      expect(
        await screen.findByRole('button', { name: 'Posting…' })
      ).toBeDisabled()
      await settle()
      expect(createNote).not.toHaveBeenCalled()

      resize.resolve(photo('heron.png'))
      await waitFor(() => expect(createNote).toHaveBeenCalledTimes(1))
      expect(vi.mocked(createNote).mock.calls[0][0].attachments).toEqual([
        expect.objectContaining({ id: 'media-heron.png' })
      ])
    })

    it('does not send when the photo turns out to be refused', async () => {
      const resize = createDeferred<File>()
      vi.mocked(resizeImage).mockReturnValueOnce(resize.promise)
      renderBox()
      fireEvent.change(screen.getByLabelText('Your reply'), {
        target: { value: 'A heron' }
      })
      paste('heron.png')
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await screen.findByRole('button', { name: 'Posting…' })
      resize.reject(new Error('broken'))
      expect(
        await screen.findByText('heron.png could not be read')
      ).toBeInTheDocument()
      await settle()
      expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
      expect(createNote).not.toHaveBeenCalled()
    })

    it('never sends to another post the box moved to meanwhile', async () => {
      const resize = createDeferred<File>()
      vi.mocked(resizeImage).mockReturnValueOnce(resize.promise)
      const view = renderBox()
      fireEvent.change(screen.getByLabelText('Your reply'), {
        target: { value: 'A heron' }
      })
      paste('heron.png')
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      view.rerender(
        <StatusReplyBox
          profile={profile}
          replyStatus={{ ...replyStatus, id: `${replyStatus.id}-other` }}
          isMediaUploadEnabled
          onCancel={vi.fn()}
          onPostCreated={vi.fn()}
        />
      )
      resize.resolve(photo('heron.png'))
      await settle()
      expect(createNote).not.toHaveBeenCalled()
      expect(
        screen.queryByRole('button', { name: 'Posting…' })
      ).not.toBeInTheDocument()
    })

    it('names a photo that another paste left no room for', async () => {
      render(
        <InstanceLimitsProvider maxMediaAttachments={1}>
          {box()}
        </InstanceLimitsProvider>
      )
      paste('heron.png')
      paste('egret.png')
      expect(
        await screen.findByText(
          'egret.png was left out: there is room for 1 attachment'
        )
      ).toBeInTheDocument()
    })
  })

  it.each([
    [
      'removed',
      () =>
        fireEvent.click(screen.getByRole('button', { name: 'Remove photo 2' }))
    ],
    [
      'closed',
      () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    ]
  ])(
    'deletes an upload that ends after a failed send, once %s',
    async (_, leave) => {
      const slow = createDeferred<UploadedAttachment>()
      uploadMock.mockImplementation((file) =>
        file.name === 'egret.png'
          ? slow.promise
          : Promise.reject(new Error('no'))
      )
      const Closable = () => {
        const [open, setOpen] = useState(true)
        return open ? box(() => setOpen(false)) : null
      }
      render(<Closable />)
      attach('heron.png', 'egret.png')
      await describeButton('Remove photo 2')
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await screen.findByText('Fail to upload heron.png')
      leave()
      await act(async () => slow.resolve(uploaded('media-egret', 'egret.png')))
      await waitFor(() =>
        expect(deleteUnpostedMedia).toHaveBeenCalledWith('media-egret')
      )
      expect(createNote).not.toHaveBeenCalled()
    }
  )

  it('never deletes a photo the server once kept a reply with', async () => {
    vi.mocked(createNote)
      .mockRejectedValueOnce(new ApiRequestError('kept', 503))
      .mockRejectedValueOnce(new ApiRequestError('gone', 410))
    renderBox()
    attach('heron.png')
    await upload()
    const post = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    const text = screen.getByLabelText('Your reply')
    post()
    await waitFor(() => expect(text).toHaveAttribute('readonly'))
    post()
    await waitFor(() => expect(text).not.toHaveAttribute('readonly'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo 1' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Remove photo 1' })
      ).not.toBeInTheDocument()
    )
    expect(deleteUnpostedMedia).not.toHaveBeenCalled()
  })

  it('suggests people while a handle is typed', async () => {
    vi.mocked(searchAccounts).mockResolvedValue([
      {
        id: '1',
        acct: 'owl@far.test',
        username: 'owl',
        display_name: 'Owl'
      } as Awaited<ReturnType<typeof searchAccounts>>[number]
    ])
    renderBox()
    const text = screen.getByLabelText<HTMLTextAreaElement>('Your reply')
    // The box takes focus, and places the caret, by itself.
    await waitFor(() => expect(text).toHaveFocus())
    fireEvent.input(text, { target: { value: '@ow' } })
    fireEvent.click(await screen.findByRole('option', { name: /Owl/ }))
    expect(text).toHaveValue('@owl@far.test ')
  })
})
