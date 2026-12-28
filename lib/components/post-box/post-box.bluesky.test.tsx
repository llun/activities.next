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

import { uploadAttachment } from '@/lib/client'
import { getBlueskyAccount } from '@/lib/client/blueskyAccount'
import type { DraftRecord } from '@/lib/client/drafts'
import { ApiRequestError } from '@/lib/client/http'
import {
  resetBlueskyAccountStore,
  setLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import { useDrafts } from '@/lib/components/drafts/DraftsProvider'
import { InstanceLimitsProvider } from '@/lib/components/instance-limits'
import * as useComposerDraftModule from '@/lib/components/post-box/useComposerDraft'
import { useConnectionStatus } from '@/lib/hooks/useConnectionStatus'
import { ActorProfile } from '@/lib/types/domain/actor'
import { StatusNote, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import {
  BLUESKY_QUOTE_TOO_LONG_MESSAGE,
  BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE,
  BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE,
  BLUESKY_REPLY_QUEUE_DISABLED_REASON,
  BLUESKY_TOO_LONG_MESSAGE
} from '@/lib/utils/blueskyText'
import { resizeImage } from '@/lib/utils/resizeImage'

import { PostBox } from './post-box'
import { createNoteMock, currentTime, profile } from './post-box.testUtils'

vi.mock('@/lib/client', () => ({
  createNote: vi.fn(),
  createPoll: vi.fn(),
  updateNote: vi.fn(),
  uploadAttachment: vi.fn(),
  uploadFitnessFile: vi.fn(),
  deleteUnpostedMedia: vi.fn().mockResolvedValue(true),
  deleteUnpostedFitnessFile: vi.fn().mockResolvedValue(true),
  getCustomEmojis: vi.fn().mockResolvedValue([]),
  getDefaultQuotePolicy: vi.fn().mockResolvedValue('public'),
  // Bluesky has only public posts, whatever the author's own default is.
  getPostingDefaults: vi.fn().mockResolvedValue({
    visibility: 'private',
    quotePolicy: 'public',
    language: 'en',
    sensitive: false
  }),
  getGallerySettings: vi.fn().mockResolvedValue(null),
  getMedia: vi.fn(),
  suggestMediaSubjects: vi.fn()
}))

vi.mock('@/lib/client/blueskyAccount', () => ({
  getBlueskyAccount: vi.fn().mockResolvedValue(null)
}))

vi.mock('@/lib/utils/resizeImage', () => ({
  resizeImage: vi.fn()
}))

vi.mock('@/lib/hooks/useConnectionStatus', () => ({
  useConnectionStatus: vi.fn(() => ({ state: 'online' }))
}))

vi.mock('@/lib/components/drafts/DraftsProvider', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDrafts: vi.fn(() => null)
}))

const blueskyAuthor: ActorProfile = {
  ...profile,
  id: 'https://bsky.app/profile/did:plc:parentauthor1234567890ab',
  username: 'parent.bsky.social',
  domain: 'bsky.app',
  name: 'Parent'
}

const blueskyReplyTarget: StatusNote = {
  id: `${blueskyAuthor.id}/post/3kparent`,
  actorId: blueskyAuthor.id,
  actor: blueskyAuthor,
  to: [ACTIVITY_STREAM_PUBLIC],
  cc: [],
  edits: [],
  isLocalActor: false,
  network: 'bluesky',
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: `${blueskyAuthor.id}/post/3kparent`,
  text: '<p>Hello Bluesky</p>',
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
}

const renderPostBox = async (maxStatusCharacters = 500) => {
  const result = render(
    <InstanceLimitsProvider maxStatusCharacters={maxStatusCharacters}>
      <PostBox
        host="activities.local"
        profile={profile}
        replyStatus={blueskyReplyTarget}
        isMediaUploadEnabled
        onDiscardReply={vi.fn()}
        onPostCreated={vi.fn()}
        onPostUpdated={vi.fn()}
        onDiscardEdit={vi.fn()}
      />
    </InstanceLimitsProvider>
  )
  await act(async () => {
    await Promise.resolve()
  })
  return result
}

describe('PostBox replying to a Bluesky post', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBlueskyAccountStore()
    vi.mocked(getBlueskyAccount).mockResolvedValue(null)
    vi.mocked(useConnectionStatus).mockReturnValue({ state: 'online' } as never)
    vi.mocked(useDrafts).mockReturnValue(null)
  })

  afterEach(() => {
    cleanup()
    resetBlueskyAccountStore()
  })

  it('shows the Bluesky reply note with linked handle when loaded and counts to 300 graphemes', async () => {
    vi.mocked(getBlueskyAccount).mockResolvedValue({
      oauthAvailable: true,
      account: {
        did: 'did:plc:me1234567890abcdefghijkl',
        handle: 'me.bsky.social',
        pdsUrl: 'https://bsky.social',
        authType: 'oauth',
        domainHandle: false,
        sessionActive: true,
        oldSignIn: false,
        missingModeration: false,
        moderationAllowed: true,
        lastSyncedAt: null,
        homePaused: false,
        syncError: null,
        crosspostByDefault: true
      },
      instanceHandle: null
    })

    await renderPostBox(1000)

    await waitFor(() => {
      expect(
        screen.getByText('Replying on Bluesky as me.bsky.social · public')
      ).toBeInTheDocument()
    })
    // Counts to 300 instead of the 1000 instance limit.
    expect(screen.getByText('300')).toBeInTheDocument()

    const textarea = screen.getByRole('textbox')
    // Does not prefill a Fediverse @user@bsky.app mention.
    expect(textarea).toHaveValue('')

    // 300 emoji = 300 graphemes (600 UTF-16 code units <= 1000, 1200 UTF-8 bytes <= 3000) -> still 0 remaining and allowed.
    fireEvent.change(textarea, {
      target: { value: '🚀'.repeat(300) }
    })
    expect(screen.getByText('0')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
  })

  it('shows the fallback note without handle when no linked account is loaded', async () => {
    await renderPostBox()

    expect(screen.getByText('Replying on Bluesky · public')).toBeInTheDocument()
  })

  it('shows warning text next to a negative count and disables Post over 300 graphemes', async () => {
    setLinkedBlueskyAccount(profile.id, {
      did: 'did:plc:me1234567890abcdefghijkl',
      handle: 'me.bsky.social',
      pdsUrl: 'https://bsky.social',
      authType: 'oauth',
      domainHandle: false,
      sessionActive: true,
      oldSignIn: false,
      missingModeration: false,
      moderationAllowed: true,
      lastSyncedAt: null,
      homePaused: false,
      syncError: null,
      crosspostByDefault: true
    })

    await renderPostBox()

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'a'.repeat(301) } })

    const warning = screen.getByText(BLUESKY_TOO_LONG_MESSAGE)
    expect(warning).toBeInTheDocument()
    expect(warning).toHaveClass('text-warning-text')
    const counter = screen.getByText('-1')
    expect(counter).toHaveClass('text-warning-text')
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()
  })

  it('takes images only, locks visibility to public, and disables poll and content warning with reasons', async () => {
    const { container } = await renderPostBox()

    const mediaButton = screen.getByRole('button', { name: /^Add media \(0\// })
    expect(mediaButton).toBeEnabled()
    const fileInput = container.querySelector('input[type="file"]')
    expect(fileInput?.getAttribute('accept')?.split(',')).toEqual(
      expect.not.arrayContaining(['video/mp4'])
    )

    fireEvent.keyDown(screen.getByRole('button', { name: 'Post options' }), {
      key: 'ArrowDown'
    })
    await screen.findByRole('menu')

    const pollItem = screen.getByRole('menuitemcheckbox', { name: 'Poll' })
    expect(pollItem).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getAllByText('Not supported on Bluesky')).toHaveLength(2)

    const cwItem = screen.getByRole('menuitemcheckbox', {
      name: 'Content warning'
    })
    expect(cwItem).toHaveAttribute('aria-disabled', 'true')

    // A Bluesky reply is always public: the line beside Post says so, and
    // there is no visibility chip to change it.
    expect(
      screen.getByText(/Replying on Bluesky.*· public/)
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /^Set visibility/ })
    ).not.toBeInTheDocument()
  })

  it('uploads an image for a Bluesky reply and posts it with the reply', async () => {
    vi.mocked(resizeImage).mockImplementation((file) => Promise.resolve(file))
    URL.createObjectURL = vi.fn(() => 'blob:bluesky-reply-image')
    URL.revokeObjectURL = vi.fn()
    vi.mocked(uploadAttachment).mockImplementation((file) =>
      Promise.resolve({
        type: 'upload',
        id: `uploaded-${file.name}`,
        mediaType: file.type,
        url: `https://activities.local/api/v1/files/${file.name}`,
        width: 640,
        height: 480,
        name: file.name
      })
    )
    createNoteMock.mockResolvedValue({
      status: {
        ...blueskyReplyTarget,
        id: 'https://bsky.app/profile/did:plc:me/post/3kwithimage'
      },
      attachments: []
    })
    const { container } = await renderPostBox()

    fireEvent.change(
      container.querySelector('input[type="file"]') as HTMLInputElement,
      {
        target: {
          files: [
            new File(['img'], 'bird.png', { type: 'image/png' }),
            new File(['vid'], 'clip.mp4', { type: 'video/mp4' })
          ]
        }
      }
    )

    // The video is turned away; the image uploads.
    expect(
      await screen.findByText(/clip\.mp4 is not an image/)
    ).toBeInTheDocument()
    await waitFor(() => {
      expect(uploadAttachment).toHaveBeenCalledTimes(1)
    })
    expect(
      screen.queryByText(BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE)
    ).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'A bird' }
    })
    const postButton = screen.getByRole('button', { name: 'Post' })
    await waitFor(() => expect(postButton).toBeEnabled())
    fireEvent.click(postButton)
    await waitFor(() => {
      expect(createNoteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          attachments: [expect.objectContaining({ id: 'uploaded-bird.png' })]
        })
      )
    })
  })

  it('submits the Bluesky reply with public visibility', async () => {
    createNoteMock.mockResolvedValue({
      status: {
        ...blueskyReplyTarget,
        id: 'https://bsky.app/profile/did:plc:me/post/3knew'
      },
      attachments: []
    })

    await renderPostBox()

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'Nice post!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => {
      expect(createNoteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Nice post!',
          visibility: 'public',
          contentWarning: '',
          attachments: [],
          replyStatus: blueskyReplyTarget
        })
      )
    })
  })

  it('enforces the instance .length limit alongside the 300-grapheme limit and shows the matching message', async () => {
    // 1) Instance limit < 300: 201 ASCII chars hits the instance limit.
    const first = await renderPostBox(200)
    expect(screen.getByText('200')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'a'.repeat(201) }
    })
    expect(
      screen.getByText('Text character limit of 200 exceeded')
    ).toBeInTheDocument()
    expect(screen.getByText('-1')).toHaveClass('text-destructive-text')
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()
    first.unmount()

    // 2) Within 300 graphemes (50 ZWJ emoji) but over 500 UTF-16 code units (550).
    await renderPostBox(500)
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '👨‍👩‍👧‍👦'.repeat(50) }
    })
    expect(
      screen.getByText('Text character limit of 500 exceeded')
    ).toBeInTheDocument()
    expect(screen.getByText('-50')).toHaveClass('text-destructive-text')
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()
  })

  it('locks the draft with the posted-not-stored message on 503 and does not offer to resend', async () => {
    createNoteMock.mockRejectedValueOnce(
      new ApiRequestError(BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE, 503)
    )

    await renderPostBox()

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'Sent to Bluesky' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => {
      expect(
        screen.getByText(BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE)
      ).toBeInTheDocument()
    })
    expect(
      screen.queryByText(/Press Post again to retry/i)
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(/Editing is locked until it is sent/i)
    ).not.toBeInTheDocument()
    expect(textarea).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()
    expect(
      screen.queryByRole('button', { name: 'Retry' })
    ).not.toBeInTheDocument()
  })

  it('does not lock the draft on 409 so the user can edit and press Post again', async () => {
    createNoteMock.mockRejectedValueOnce(
      new ApiRequestError('Another Bluesky reply is already in progress.', 409)
    )

    await renderPostBox()

    const textarea = screen.getByRole('textbox')
    const postButton = screen.getByRole('button', { name: 'Post' })
    fireEvent.change(textarea, { target: { value: 'First try' } })
    fireEvent.click(postButton)

    await waitFor(() => {
      expect(
        screen.getByText('Another Bluesky reply is already in progress.')
      ).toBeInTheDocument()
    })
    expect(textarea).not.toHaveAttribute('readonly')
    expect(postButton).toBeEnabled()
    expect(
      screen.queryByText(/Your post is still being sent/i)
    ).not.toBeInTheDocument()

    createNoteMock.mockResolvedValueOnce({
      status: {
        ...blueskyReplyTarget,
        id: 'https://bsky.app/profile/did:plc:me/post/3kretry409'
      },
      attachments: []
    })
    fireEvent.change(textarea, { target: { value: 'Edited after 409' } })
    fireEvent.click(postButton)

    await waitFor(() => {
      expect(createNoteMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: 'Edited after 409' })
      )
    })
  })

  it('does not lock the draft on a 503 with a different error message', async () => {
    createNoteMock.mockRejectedValueOnce(
      new ApiRequestError('Service Unavailable', 503)
    )

    await renderPostBox()

    const textarea = screen.getByRole('textbox')
    const postButton = screen.getByRole('button', { name: 'Post' })
    fireEvent.change(textarea, { target: { value: 'Try before 503' } })
    fireEvent.click(postButton)

    await waitFor(() => {
      expect(screen.getByText('Service Unavailable')).toBeInTheDocument()
    })
    expect(
      screen.queryByText(BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE)
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/Your post was saved/i)).not.toBeInTheDocument()
    expect(textarea).not.toHaveAttribute('readonly')
    expect(postButton).toBeEnabled()

    createNoteMock.mockResolvedValueOnce({
      status: {
        ...blueskyReplyTarget,
        id: 'https://bsky.app/profile/did:plc:me/post/3kretry503'
      },
      attachments: []
    })
    fireEvent.change(textarea, { target: { value: 'Edited after 503' } })
    fireEvent.click(postButton)

    await waitFor(() => {
      expect(createNoteMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: 'Edited after 503' })
      )
    })
  })

  it('disables Send when online when offline with the Bluesky reply reason', async () => {
    vi.mocked(useConnectionStatus).mockReturnValue({
      state: 'offline'
    } as never)
    vi.mocked(useDrafts).mockReturnValue({
      accountId: 'account-1',
      actorId: profile.id,
      count: 0,
      available: true,
      refresh: vi.fn()
    } as never)

    await renderPostBox()

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Offline Bluesky reply' }
    })

    const queueButton = screen.getByRole('button', { name: 'Send when online' })
    expect(queueButton).toHaveAttribute('aria-disabled', 'true')
    expect(queueButton).toHaveAccessibleDescription(
      BLUESKY_REPLY_QUEUE_DISABLED_REASON
    )
    expect(
      screen.getByText(BLUESKY_REPLY_QUEUE_DISABLED_REASON)
    ).toBeInTheDocument()
  })

  it('blocks submit and does not upload or drop a video when a Bluesky reply draft carries one', async () => {
    const file = new File(['img-bytes'], 'draft-photo.mp4', {
      type: 'video/mp4'
    })
    const originalCreateObjectURL = URL.createObjectURL
    const originalRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:postbox-draft-photo')
    URL.revokeObjectURL = vi.fn()
    const loadFilesSpy = vi
      .spyOn(useComposerDraftModule, 'loadDraftFiles')
      .mockResolvedValue(
        new Map([['local-pb-1', { file, mimeType: 'video/mp4' }]])
      )

    const draftWithAttachment: DraftRecord = {
      id: 'draft-postbox-bsky-media',
      accountId: 'account-1',
      actorId: profile.id,
      revision: 1,
      createdAt: currentTime,
      updatedAt: currentTime,
      composer: 'post-box',
      text: 'PostBox Bluesky reply with photo',
      contentWarning: '',
      contentWarningVisible: false,
      visibility: 'public',
      quoteApprovalPolicy: 'public',
      replyTo: blueskyReplyTarget,
      attachments: [
        {
          localId: 'local-pb-1',
          owned: true,
          mediaType: 'video/mp4',
          fileName: 'draft-photo.mp4',
          description: '',
          decorative: false,
          hasBlob: true
        }
      ]
    }

    try {
      const { container } = render(
        <InstanceLimitsProvider maxStatusCharacters={500}>
          <PostBox
            host="activities.local"
            profile={profile}
            replyStatus={blueskyReplyTarget}
            draft={draftWithAttachment}
            isMediaUploadEnabled
            onDiscardReply={vi.fn()}
            onPostCreated={vi.fn()}
            onPostUpdated={vi.fn()}
            onDiscardEdit={vi.fn()}
          />
        </InstanceLimitsProvider>
      )

      await waitFor(() => {
        expect(
          screen.getByText(BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE)
        ).toBeInTheDocument()
      })
      const postButton = screen.getByRole('button', { name: 'Post' })
      expect(postButton).toBeDisabled()
      // Restoring a Bluesky reply draft must not start uploading its attachment.
      expect(uploadAttachment).not.toHaveBeenCalled()

      // Direct form submit and Ctrl+Enter are blocked without uploading or posting.
      const form = container.querySelector('form') as HTMLFormElement
      fireEvent.submit(form)
      fireEvent.keyDown(screen.getByRole('textbox'), {
        ctrlKey: true,
        code: 'Enter'
      })
      expect(uploadAttachment).not.toHaveBeenCalled()
      expect(createNoteMock).not.toHaveBeenCalled()
      expect(screen.getByRole('textbox')).toHaveValue(
        'PostBox Bluesky reply with photo'
      )

      // Removing the attachment clears the warning and lets the reply post.
      fireEvent.click(
        screen.getByRole('button', { name: 'Remove media draft-photo.mp4' })
      )
      expect(
        screen.queryByText(BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE)
      ).not.toBeInTheDocument()
      expect(postButton).toBeEnabled()

      createNoteMock.mockResolvedValueOnce({
        status: {
          ...blueskyReplyTarget,
          id: 'https://bsky.app/profile/did:plc:me/post/3kpostboxok'
        },
        attachments: []
      })
      fireEvent.click(postButton)
      await waitFor(() => {
        expect(createNoteMock).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'PostBox Bluesky reply with photo',
            attachments: []
          })
        )
      })
      expect(uploadAttachment).not.toHaveBeenCalled()
    } finally {
      loadFilesSpy.mockRestore()
      URL.createObjectURL = originalCreateObjectURL
      URL.revokeObjectURL = originalRevokeObjectURL
    }
  })
})

describe('PostBox quoting a Bluesky post', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBlueskyAccountStore()
    vi.mocked(getBlueskyAccount).mockResolvedValue(null)
    vi.mocked(useConnectionStatus).mockReturnValue({ state: 'online' } as never)
    vi.mocked(useDrafts).mockReturnValue(null)
  })

  afterEach(() => {
    cleanup()
    resetBlueskyAccountStore()
  })

  const renderQuoteBox = async () => {
    render(
      <InstanceLimitsProvider maxStatusCharacters={500}>
        <PostBox
          host="activities.local"
          profile={profile}
          quotedStatus={blueskyReplyTarget}
          isMediaUploadEnabled
          onDiscardReply={vi.fn()}
          onPostCreated={vi.fn()}
          onPostUpdated={vi.fn()}
          onDiscardEdit={vi.fn()}
        />
      </InstanceLimitsProvider>
    )
    await act(async () => {
      await Promise.resolve()
    })
  }

  it('says it quotes on Bluesky, counts to 300 and posts publicly with no content warning', async () => {
    createNoteMock.mockResolvedValue({
      status: {
        ...blueskyReplyTarget,
        id: 'https://bsky.app/profile/did:plc:me/post/3kquote'
      },
      attachments: []
    })
    await renderQuoteBox()

    expect(screen.getByText('Quoting on Bluesky · public')).toBeInTheDocument()
    // No visibility picker: a Bluesky quote is always public.
    expect(
      screen.queryByRole('button', { name: /^Set visibility/ })
    ).not.toBeInTheDocument()

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'x'.repeat(301) } })
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()
    expect(screen.getByText(BLUESKY_QUOTE_TOO_LONG_MESSAGE)).toBeInTheDocument()

    fireEvent.change(textarea, { target: { value: 'Look at this' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => {
      expect(createNoteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Look at this',
          visibility: 'public',
          contentWarning: '',
          quotedStatus: blueskyReplyTarget
        })
      )
    })
  })
})
