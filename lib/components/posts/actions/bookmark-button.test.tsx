/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { FC } from 'react'

import { bookmarkStatus, undoBookmarkStatus } from '@/lib/client'
import { createDeferred } from '@/lib/testing/deferred'
import { StatusNote, StatusPoll, StatusType } from '@/lib/types/domain/status'

import { BookmarkButton } from './bookmark-button'
import { useBookmarkState } from './useBookmarkState'

vi.mock('@/lib/client', () => ({
  bookmarkStatus: vi.fn(),
  undoBookmarkStatus: vi.fn()
}))

const currentTime = new Date('2026-04-26T10:00:00.000Z').getTime()

const status: StatusNote = {
  id: 'https://activities.local/users/llun/statuses/post-1',
  actorId: 'https://activities.local/users/llun',
  actor: {
    id: 'https://activities.local/users/llun',
    username: 'llun',
    domain: 'activities.local',
    name: 'Llun',
    followersUrl: 'https://activities.local/users/llun/followers',
    inboxUrl: 'https://activities.local/users/llun/inbox',
    sharedInboxUrl: 'https://activities.local/inbox',
    followingCount: 0,
    followersCount: 0,
    statusCount: 0,
    lastStatusAt: null,
    createdAt: currentTime
  },
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://activities.local/@llun/post-1',
  text: 'Post content',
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

interface HarnessProps {
  status: StatusNote | StatusPoll
  onBookmarkChanged?: (
    status: StatusNote | StatusPoll,
    isBookmarked: boolean
  ) => void
}

// The action row owns the state and the button only renders it, so the tests
// wire the two together the same way `Actions` does.
const BookmarkAction: FC<HarnessProps> = ({ status, onBookmarkChanged }) => {
  const state = useBookmarkState({ status, onBookmarkChanged })
  return <BookmarkButton state={state} />
}

describe('BookmarkButton', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows an error and keeps state when bookmarking fails', async () => {
    ;(bookmarkStatus as jest.Mock).mockResolvedValue(false)
    const onBookmarkChanged = vi.fn()

    render(
      <BookmarkAction status={status} onBookmarkChanged={onBookmarkChanged} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Save post' }))

    expect(
      await screen.findByText('Failed to save post. Please try again.')
    ).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('bookmark-error')).toHaveAttribute(
      'data-row-overlay'
    )
    expect(
      screen.getByRole('button', { name: 'Save post' })
    ).toBeInTheDocument()
    expect(onBookmarkChanged).not.toHaveBeenCalled()
  })

  // Trailing buttons (bookmark, reaction) centre their error message so it
  // cannot pass either edge of the action row once counts push them along.
  it('centres the bookmark error under the button', async () => {
    ;(bookmarkStatus as jest.Mock).mockResolvedValue(false)

    render(<BookmarkAction status={status} />)

    fireEvent.click(screen.getByRole('button', { name: 'Save post' }))

    expect(await screen.findByTestId('bookmark-error')).toHaveClass(
      'left-1/2',
      '-translate-x-1/2'
    )
  })

  it('shows an error and keeps state when removing a bookmark fails', async () => {
    ;(undoBookmarkStatus as jest.Mock).mockResolvedValue(false)
    const onBookmarkChanged = vi.fn()

    render(
      <BookmarkAction
        status={{ ...status, isActorBookmarked: true }}
        onBookmarkChanged={onBookmarkChanged}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove from saved' }))

    expect(
      await screen.findByText('Failed to remove from saved. Please try again.')
    ).toHaveAttribute('role', 'alert')
    expect(
      screen.getByRole('button', { name: 'Remove from saved' })
    ).toBeInTheDocument()
    expect(onBookmarkChanged).not.toHaveBeenCalled()
  })

  it('shows an error when the bookmark request rejects', async () => {
    ;(bookmarkStatus as jest.Mock).mockRejectedValue(new Error('network down'))

    render(<BookmarkAction status={status} />)

    fireEvent.click(screen.getByRole('button', { name: 'Save post' }))

    expect(
      await screen.findByText('Failed to save post. Please try again.')
    ).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('button', { name: 'Save post' })).toBeEnabled()
  })

  it('auto-dismisses bookmark errors after a short delay', async () => {
    vi.useFakeTimers()
    const deferred = createDeferred<boolean>()
    ;(bookmarkStatus as jest.Mock).mockReturnValue(deferred.promise)

    try {
      render(<BookmarkAction status={status} />)

      fireEvent.click(screen.getByRole('button', { name: 'Save post' }))

      await act(async () => {
        deferred.resolve(false)
        await deferred.promise
      })

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Failed to save post. Please try again.'
      )

      act(() => {
        vi.advanceTimersByTime(4000)
      })

      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
