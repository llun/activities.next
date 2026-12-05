/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import {
  createMockNote,
  createMockPhoto,
  mockAlice,
  mockBob,
  mockCarol
} from '@/lib/components/posts/__fixtures__/timeline-context'
import { PostModerationProvider } from '@/lib/components/preferences/PostModerationContext'
import type { Status } from '@/lib/types/domain/status'

import { InsetReply } from './combined-post-list-item'
import { Post } from './post'
import { SelfThreadRun } from './self-thread-run'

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

  it('replaces a hidden tucked InsetReply with the hidden reply row', () => {
    const hiddenInset = createMockNote({
      id: 'https://activities.local/users/bob/statuses/tucked-hidden',
      actor: mockBob,
      text: 'Hidden tucked reply',
      reply: 'https://activities.local/users/alice/statuses/part-1',
      blueskyLabels: [{ val: '!hide', src: 'moderation' }]
    })

    render(
      <PostModerationProvider actorId="viewer">
        <InsetReply
          status={hiddenInset}
          host="activities.local"
          currentTime={Date.now()}
          currentActor={mockAlice}
          showActions
          onOpenStatus={vi.fn()}
          onShowMedia={vi.fn()}
        />
      </PostModerationProvider>
    )

    const row = screen.getByText('Reply hidden by your Bluesky settings')
    expect(row).toBeInTheDocument()
    expect(row.closest('div')).toHaveClass('mt-2')
    expect(screen.queryByText('Hidden tucked reply')).not.toBeInTheDocument()
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('group', { name: /Reply by/ })
    ).not.toBeInTheDocument()
  })

  it('keeps non-hidden insets and omits the hidden author avatar on a hidden SelfThreadRun first part', () => {
    const part1 = createMockNote({
      id: 'https://activities.local/users/bob/statuses/run-1',
      actor: mockBob,
      text: 'Hidden first thread part',
      blueskyLabels: [{ val: '!hide', src: 'moderation' }]
    })
    const part2 = createMockNote({
      id: 'https://activities.local/users/bob/statuses/run-2',
      actor: mockBob,
      text: 'Visible second thread part',
      reply: part1.id
    })
    const visibleInset = createMockNote({
      id: 'https://activities.local/users/carol/statuses/inset-visible',
      actor: mockCarol,
      text: 'Visible tucked reply under hidden part',
      reply: part1.id
    })
    const hiddenInset = createMockNote({
      id: 'https://activities.local/users/alice/statuses/inset-hidden',
      actor: mockAlice,
      text: 'Hidden tucked reply under hidden part',
      reply: part1.id,
      blueskyLabels: [{ val: '!hide', src: 'moderation' }]
    })

    render(
      <PostModerationProvider actorId="viewer">
        <SelfThreadRun
          parts={[
            { status: part1, insets: [visibleInset, hiddenInset] },
            { status: part2, insets: [] }
          ]}
          host="activities.local"
          currentTime={Date.now()}
          canCompose={false}
          activeComposer={null}
          openReply={vi.fn()}
          openQuote={vi.fn()}
          openEdit={vi.fn()}
          close={vi.fn()}
          onOpenStatus={vi.fn()}
          onShowMedia={vi.fn()}
        />
      </PostModerationProvider>
    )

    const part1El = screen.getByTestId(`status-${part1.id}`)
    expect(
      within(part1El).getByText('Post hidden by your Bluesky settings')
    ).toBeInTheDocument()
    expect(
      within(part1El).queryByText('Hidden first thread part')
    ).not.toBeInTheDocument()

    // Rail column stays with a connecting rail line, but renders no avatar for the hidden author.
    const railColumn = part1El.firstElementChild as HTMLElement
    expect(railColumn.querySelector('img')).toBeNull()
    expect(railColumn.querySelector('a')).toBeNull()
    expect(railColumn.querySelectorAll('span[aria-hidden="true"]').length).toBe(
      2
    )

    // Visible inset under the hidden part still renders; hidden inset becomes a hidden row.
    expect(
      within(screen.getByTestId(`status-${visibleInset.id}`)).getByText(
        'Visible tucked reply under hidden part'
      )
    ).toBeInTheDocument()
    const hiddenInsetEl = screen.getByTestId(`status-${hiddenInset.id}`)
    expect(
      within(hiddenInsetEl).getByText('Reply hidden by your Bluesky settings')
    ).toBeInTheDocument()
    expect(
      within(hiddenInsetEl).queryByText('Hidden tucked reply under hidden part')
    ).not.toBeInTheDocument()

    expect(screen.getByText('Visible second thread part')).toBeInTheDocument()
  })
})
