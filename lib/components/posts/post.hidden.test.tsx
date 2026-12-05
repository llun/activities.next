/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import {
  createMockNote,
  createMockPhoto,
  mockAlice,
  mockBob
} from '@/lib/components/posts/__fixtures__/timeline-context'
import { PostModerationProvider } from '@/lib/components/preferences/PostModerationContext'
import type { Status } from '@/lib/types/domain/status'

import { Post } from './post'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() })
}))

vi.mock('@/lib/client', () => ({
  bookmarkStatus: vi.fn(),
  undoBookmarkStatus: vi.fn(),
  deleteStatus: vi.fn(),
  likeStatus: vi.fn(),
  undoLikeStatus: vi.fn(),
  repostStatus: vi.fn(),
  undoRepostStatus: vi.fn(),
  updateStatusVisibility: vi.fn(),
  getRelationship: vi.fn().mockResolvedValue(null),
  mute: vi.fn(),
  unmute: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  createReport: vi.fn(),
  retryFitnessProcessing: vi.fn(),
  getFitnessProcessingState: vi.fn().mockResolvedValue(null),
  getTranslationCapability: vi.fn(),
  getTranslationLanguages: vi.fn(),
  translateStatus: vi.fn(),
  reactToStatus: vi.fn(),
  unreactFromStatus: vi.fn(),
  getCustomEmojis: vi.fn().mockResolvedValue([]),
  getStatusById: vi.fn().mockResolvedValue(null),
  getBlueskyLabelPreferences: vi.fn()
}))

const renderPost = (
  status: Status,
  {
    actorId = 'viewer',
    showActions = false
  }: { actorId?: string | null; showActions?: boolean } = {}
) =>
  render(
    <PostModerationProvider actorId={actorId}>
      <Post
        host="activities.local"
        currentTime={Date.now()}
        status={status}
        showActions={showActions}
        currentActor={showActions ? mockAlice : undefined}
        onShowAttachment={vi.fn()}
      />
    </PostModerationProvider>
  )

describe('Post moderation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('replaces a hidden reply with the hidden row', () => {
    renderPost(
      createMockNote({
        id: 'https://activities.local/users/bob/statuses/reply',
        actor: mockBob,
        text: 'Hidden reply text',
        reply: 'https://activities.local/users/alice/statuses/parent',
        blueskyLabels: [{ val: '!hide', src: 'moderation' }]
      }),
      { showActions: true }
    )

    expect(
      screen.getByText('Reply hidden by your Bluesky settings')
    ).toBeInTheDocument()
    expect(screen.queryByText('Hidden reply text')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Reply to post/ })
    ).not.toBeInTheDocument()
  })

  it('replaces a hidden top-level post with the hidden row', () => {
    renderPost(
      createMockNote({
        id: 'https://activities.local/users/bob/statuses/post',
        actor: mockBob,
        text: 'Hidden post text',
        blueskyLabels: [{ val: '!hide', src: 'moderation' }]
      }),
      { showActions: true }
    )

    expect(
      screen.getByText('Post hidden by your Bluesky settings')
    ).toBeInTheDocument()
    expect(screen.queryByText('Hidden post text')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Reply to post/ })
    ).not.toBeInTheDocument()
  })

  it('puts a warn-labeled post behind the content warning card', () => {
    renderPost(
      createMockNote({
        id: 'https://activities.local/users/bob/statuses/warned',
        actor: mockBob,
        text: 'Misleading post text',
        blueskyLabels: [{ val: 'misleading', src: 'moderation' }]
      })
    )

    expect(
      screen.getByText(/Sensitive content — Misleading/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/labeled by Bluesky Moderation/)
    ).toBeInTheDocument()
    expect(screen.queryByText('Misleading post text')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))

    expect(screen.getByText('Misleading post text')).toBeInTheDocument()
  })

  it('covers the media of a sensitive fediverse post', () => {
    const statusId = 'https://remote.example/users/bob/statuses/photo'
    renderPost(
      createMockNote({
        id: statusId,
        actor: mockBob,
        actorId: 'https://remote.example/users/bob',
        isLocalActor: false,
        sensitive: true,
        attachments: [
          createMockPhoto(
            { id: statusId, actorId: 'https://remote.example/users/bob' },
            'A heron'
          )
        ]
      })
    )

    expect(screen.getByText('Sensitive media')).toBeInTheDocument()
    expect(
      screen.getByText('Marked sensitive by the author')
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Open media: A heron' })
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show' }))

    expect(
      screen.getByRole('button', { name: 'Open media: A heron' })
    ).toBeInTheDocument()
  })

  it('never covers the viewer’s own post', () => {
    const statusId = 'https://activities.local/users/bob/statuses/own'
    renderPost(
      createMockNote({
        id: statusId,
        actor: mockBob,
        sensitive: true,
        attachments: [
          createMockPhoto({ id: statusId, actorId: mockBob.id }, 'A heron')
        ]
      }),
      { actorId: mockBob.id }
    )

    expect(
      screen.getByRole('button', { name: 'Open media: A heron' })
    ).toBeInTheDocument()
    expect(screen.queryByText('Sensitive media')).not.toBeInTheDocument()
  })
})
