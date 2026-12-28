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

import { getStatusForWeb } from '@/lib/client'
import { useDrafts } from '@/lib/components/drafts/DraftsProvider'
import { InstanceLimitsProvider } from '@/lib/components/instance-limits'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import {
  BLUESKY_EDIT_REASONS,
  BLUESKY_EDIT_WINDOW_MS
} from '@/lib/utils/blueskyEditEligibility'

import { PostBox } from './post-box'
import {
  editStatus,
  existingAttachment,
  profile,
  updateNoteMock
} from './post-box.testUtils'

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
  getPostingDefaults: vi.fn().mockResolvedValue({
    visibility: 'public',
    quotePolicy: 'public',
    language: 'en',
    sensitive: false
  }),
  getGallerySettings: vi.fn().mockResolvedValue(null),
  getMedia: vi.fn(),
  getStatusForWeb: vi.fn().mockResolvedValue(null),
  suggestMediaSubjects: vi.fn()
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

const BLUESKY_DID = 'did:plc:ownbsky1234567890abcdefg'
const BLUESKY_AUTHOR: ActorProfile = {
  ...profile,
  id: `https://bsky.app/profile/${BLUESKY_DID}`,
  username: 'me.bsky.social',
  domain: 'bsky.app',
  name: 'Me'
}

const POST_ID = `${BLUESKY_AUTHOR.id}/post/3kown`

// Bluesky stores a post's text as HTML: the composer opens it as the plain
// text Bluesky edits, never as Markdown.
const makeOwnBlueskyStatus = (
  edits: StatusNote['blueskyOwnEdit'] = {
    editWindowStart: Date.now(),
    editState: null,
    editReason: null
  }
): StatusNote =>
  ({
    ...editStatus,
    id: POST_ID,
    actorId: BLUESKY_AUTHOR.id,
    actor: BLUESKY_AUTHOR,
    isLocalActor: false,
    network: 'bluesky',
    to: [ACTIVITY_STREAM_PUBLIC],
    text: '<p>Hello <a href="https://example.com/page">example.com/page</a></p>',
    // A Bluesky post's images have no media row here.
    attachments: [
      {
        ...existingAttachment,
        id: 'bsky-image',
        url: 'https://cdn.bsky.app/img/feed_fullsize/plain/x/y@jpeg',
        name: 'A heron',
        mediaId: null
      }
    ],
    blueskyOwnEdit: edits
  }) as unknown as StatusNote

// The record's own text: a link as it shows.
const PLAIN_TEXT = 'Hello example.com/page'

const renderPostBox = async (
  props: Partial<Parameters<typeof PostBox>[0]> = {}
) => {
  const result = render(
    <InstanceLimitsProvider maxStatusCharacters={5000}>
      <PostBox
        host="activities.local"
        profile={profile}
        isMediaUploadEnabled
        onDiscardReply={vi.fn()}
        onPostCreated={vi.fn()}
        onPostUpdated={vi.fn()}
        onDiscardEdit={vi.fn()}
        {...props}
      />
    </InstanceLimitsProvider>
  )
  await act(async () => {
    await Promise.resolve()
  })
  return result
}

const message = () => screen.getByPlaceholderText('What is on your mind?')

describe('PostBox editing the viewer’s own Bluesky post', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDrafts).mockReturnValue(null)
    vi.mocked(getStatusForWeb).mockResolvedValue(null)
    updateNoteMock.mockResolvedValue({
      content: '<p>Hello Bluesky again</p>',
      spoilerText: '',
      mediaAttachments: [],
      status: {
        id: POST_ID,
        text: 'Hello Bluesky again',
        createdAt: editStatus.createdAt,
        updatedAt: editStatus.updatedAt,
        reply: ''
      }
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('opens the post as the plain text Bluesky edits, not as Markdown', async () => {
    await renderPostBox({ editStatus: makeOwnBlueskyStatus() })

    expect(message()).toHaveValue(PLAIN_TEXT)
    expect(getStatusForWeb).toHaveBeenCalledWith(POST_ID)
  })

  it('offers no content warning, poll, visibility, cross-post or media controls', async () => {
    await renderPostBox({ editStatus: makeOwnBlueskyStatus() })

    expect(
      screen.queryByRole('button', { name: /^Set visibility/ })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Also post to Bluesky/ })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /^Add media/ })
    ).not.toBeInTheDocument()
    // The post's images stay, but they cannot leave or change order.
    expect(
      screen.queryByRole('button', { name: /Remove media/ })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('textbox', { name: 'Content warning' })
    ).toBeNull()

    fireEvent.keyDown(screen.getByRole('button', { name: 'Post options' }), {
      key: 'ArrowDown'
    })
    const menu = await screen.findByRole('menu')
    expect(
      screen.queryByRole('menuitemcheckbox', { name: 'Poll' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('menuitemcheckbox', { name: 'Content warning' })
    ).not.toBeInTheDocument()
    fireEvent.keyDown(menu, { key: 'Escape' })
  })

  it('counts down Bluesky’s edit window for the post itself', async () => {
    const startedAt = Date.UTC(2026, 11, 16, 9, 0, 0)
    vi.useFakeTimers()
    vi.setSystemTime(startedAt)
    try {
      await renderPostBox({
        editStatus: makeOwnBlueskyStatus({
          editWindowStart: startedAt,
          editState: null,
          editReason: null
        })
      })

      expect(
        screen.getByText('5:00 left to edit on Bluesky')
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts the countdown from the post’s age, not from five minutes', async () => {
    const now = Date.UTC(2026, 11, 16, 9, 0, 48)
    vi.useFakeTimers()
    vi.setSystemTime(now)
    try {
      await renderPostBox({
        editStatus: makeOwnBlueskyStatus({
          editWindowStart: now - 48_000,
          editState: null,
          editReason: null
        })
      })

      const note = screen.getByText('4:12 left to edit on Bluesky')
      expect(note).toHaveClass('text-muted-foreground')

      await act(async () => {
        vi.advanceTimersByTime(2_000)
      })
      expect(
        screen.getByText('4:10 left to edit on Bluesky')
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says the edit stays here, in the warning colour, once the post was edited here', async () => {
    await renderPostBox({
      editStatus: {
        ...makeOwnBlueskyStatus(),
        edits: [
          {
            text: '<p>Earlier</p>',
            summary: null,
            createdAt: Date.now() - 60_000,
            editedAt: Date.now() - 30_000
          }
        ]
      } as unknown as StatusNote
    })

    const note = screen.getByText(
      `Stays here: ${BLUESKY_EDIT_REASONS.alreadyEdited}`
    )
    expect(note).toHaveClass('text-warning-text')
    expect(
      screen.queryByText(/left to edit on Bluesky/)
    ).not.toBeInTheDocument()
  })

  it('says the edit stays here once Bluesky took its one', async () => {
    vi.mocked(getStatusForWeb).mockResolvedValue(
      makeOwnBlueskyStatus({
        editWindowStart: Date.now(),
        editState: 'shown',
        editReason: null
      })
    )
    await renderPostBox({ editStatus: makeOwnBlueskyStatus() })

    expect(
      await screen.findByText(
        `Stays here: ${BLUESKY_EDIT_REASONS.alreadyEdited}`
      )
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/left to edit on Bluesky/)
    ).not.toBeInTheDocument()
  })

  it('says a post older than the window cannot be edited on Bluesky', async () => {
    await renderPostBox({
      editStatus: {
        ...makeOwnBlueskyStatus(),
        createdAt: Date.now() - BLUESKY_EDIT_WINDOW_MS - 1_000,
        blueskyOwnEdit: undefined
      } as StatusNote
    })

    expect(
      screen.getByText(`Stays here: ${BLUESKY_EDIT_REASONS.windowOver}`)
    ).toBeInTheDocument()
  })

  it('shows nothing about the window on a young post the server says nothing about', async () => {
    await renderPostBox({
      editStatus: {
        ...makeOwnBlueskyStatus(),
        createdAt: Date.now(),
        blueskyOwnEdit: undefined
      } as StatusNote
    })

    expect(screen.queryByText(/Stays here:/)).not.toBeInTheDocument()
    expect(
      screen.queryByText(/left to edit on Bluesky/)
    ).not.toBeInTheDocument()
  })

  it('edits an image’s alt text alone, sending only that', async () => {
    await renderPostBox({ editStatus: makeOwnBlueskyStatus() })
    const alt = screen.getByLabelText('Image 1 description')
    expect(alt).toHaveValue('A heron')
    expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled()

    fireEvent.change(alt, { target: { value: 'A grey heron fishing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))

    await waitFor(() => expect(updateNoteMock).toHaveBeenCalled())
    expect(updateNoteMock).toHaveBeenCalledWith({
      statusId: POST_ID,
      message: undefined,
      contentWarning: '',
      attachments: undefined,
      mediaAttributes: [
        { id: 'bsky-image', description: 'A grey heron fishing' }
      ]
    })
  })

  it('sends the plain text and leaves the images alone', async () => {
    await renderPostBox({
      editStatus: {
        ...makeOwnBlueskyStatus(),
        text: '<p>Hello Bluesky</p>'
      } as StatusNote
    })
    expect(message()).toHaveValue('Hello Bluesky')

    fireEvent.change(message(), { target: { value: 'Hello Bluesky again' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))

    await waitFor(() => expect(updateNoteMock).toHaveBeenCalled())
    expect(updateNoteMock).toHaveBeenCalledWith({
      statusId: POST_ID,
      message: 'Hello Bluesky again',
      contentWarning: '',
      attachments: undefined,
      mediaAttributes: undefined
    })
  })
})
