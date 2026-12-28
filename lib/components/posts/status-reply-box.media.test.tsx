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

import {
  createNote,
  deleteUnpostedMedia,
  searchAccounts,
  updateMediaDetails,
  uploadAttachment
} from '@/lib/client'
import { resetConnectionForTesting } from '@/lib/client/connection'
import {
  mediaEntity,
  profile,
  resetPostBoxMediaMocks,
  uploaded
} from '@/lib/components/post-box/post-box-media.testUtils'
import { createDeferred } from '@/lib/testing/deferred'
import type { UploadedAttachment } from '@/lib/types/domain/attachment'
import { type StatusNote, StatusType } from '@/lib/types/domain/status'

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
    resetConnectionForTesting()
    resetPostBoxMediaMocks()
  })
  afterEach(cleanup)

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
