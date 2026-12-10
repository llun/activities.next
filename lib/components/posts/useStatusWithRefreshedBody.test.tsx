/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, render, renderHook, screen } from '@testing-library/react'
import { ReactNode } from 'react'

import {
  publishRefreshedStatus,
  resetRefreshedStatusesForTesting
} from '@/lib/client/refreshedStatuses'
import type { StatusNote } from '@/lib/types/domain/status'

import { Post } from './post'
import { PostBody } from './post-body'
import { currentTime, status } from './post.testUtils'
import { useStatusWithRefreshedBody } from './useStatusWithRefreshedBody'

vi.mock('./collapsible-content', () => ({
  CollapsibleContent: ({ children }: { children: ReactNode }) => (
    <div data-testid="collapsible-content">{children}</div>
  )
}))

vi.mock('./poll', () => ({
  Poll: () => null
}))

vi.mock('./attachments', () => ({
  Attachments: () => null
}))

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
  getStatusById: vi.fn().mockResolvedValue(null)
}))

const processingStatus: StatusNote = {
  ...status,
  id: 'https://activities.local/users/llun/statuses/fitness-1',
  text: 'Processing run…',
  summary: null,
  fitness: {
    id: 'fitness-1',
    fileName: 'run.tcx',
    fileType: 'tcx',
    mimeType: 'application/vnd.garmin.tcx+xml',
    bytes: 1024,
    url: '/api/v1/fitness-files/fitness-1',
    processingStatus: 'processing'
  } as unknown as StatusNote['fitness']
}

const refreshedStatus: StatusNote = {
  ...processingStatus,
  text: 'Morning run',
  sanitizedHtml: '<p>Morning run</p>',
  updatedAt: currentTime + 1_000,
  fitness: {
    ...processingStatus.fitness,
    processingStatus: 'completed',
    hasMapData: true
  } as unknown as StatusNote['fitness']
}

describe('useStatusWithRefreshedBody', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetRefreshedStatusesForTesting()
  })

  it('renders the refreshed body in a PostBody given the raw status', () => {
    render(
      <PostBody
        host="activities.local"
        currentTime={currentTime}
        status={processingStatus}
      />
    )

    expect(screen.getByText('Processing run…')).toBeInTheDocument()

    act(() => publishRefreshedStatus(refreshedStatus))

    expect(screen.getByText('Morning run')).toBeInTheDocument()
    expect(screen.queryByText('Processing run…')).not.toBeInTheDocument()
  })

  it('keeps a newer edited feed copy over the refreshed body', () => {
    const { rerender } = render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={processingStatus}
        onShowAttachment={vi.fn()}
      />
    )

    act(() => publishRefreshedStatus(refreshedStatus))
    expect(screen.getByText('Morning run')).toBeInTheDocument()

    const edited: StatusNote = {
      ...processingStatus,
      text: 'Edited after the refresh',
      sanitizedHtml: '<p>Edited after the refresh</p>',
      updatedAt: currentTime + 2_000
    }
    rerender(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={edited}
        onShowAttachment={vi.fn()}
      />
    )

    expect(screen.getByText('Edited after the refresh')).toBeInTheDocument()
    expect(screen.queryByText('Morning run')).not.toBeInTheDocument()
  })

  it('keeps the feed copy like and bookmark flags', () => {
    const liked: StatusNote = {
      ...processingStatus,
      isActorLiked: true,
      isActorBookmarked: true
    }
    const { result } = renderHook(() => useStatusWithRefreshedBody(liked))

    act(() => publishRefreshedStatus(refreshedStatus))

    expect(result.current).toMatchObject({
      text: 'Morning run',
      isActorLiked: true,
      isActorBookmarked: true
    })
  })
})
