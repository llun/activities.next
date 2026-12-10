/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, render, screen, within } from '@testing-library/react'
import { ReactNode } from 'react'

import {
  publishRefreshedStatus,
  resetRefreshedStatusesForTesting
} from '@/lib/client/refreshedStatuses'
import type { StatusNote } from '@/lib/types/domain/status'

import { CombinedPostListItem } from './combined-post-list-item'
import { currentTime, status } from './post.testUtils'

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

vi.mock('./post-header', () => ({
  PostHeader: ({ status }: { status: StatusNote }) => (
    <div data-testid="post-header">{status.text}</div>
  )
}))

vi.mock('./actions/actions', () => ({
  Actions: ({ status }: { status: StatusNote }) => (
    <div data-testid="actions">{status.text}</div>
  )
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

const renderCombined = () =>
  render(
    <CombinedPostListItem
      parts={[{ status: processingStatus, insets: [] }]}
      rowIds={[processingStatus.id]}
      host="activities.local"
      currentTime={currentTime}
      canCompose={false}
      activeComposer={null}
      openReply={vi.fn()}
      openQuote={vi.fn()}
      openEdit={vi.fn()}
      close={vi.fn()}
      onOpenStatus={vi.fn()}
      onShowMedia={vi.fn()}
      onShowSeparate={vi.fn()}
    />
  )

describe('CombinedPostListItem', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetRefreshedStatusesForTesting()
  })

  it('gives the header, body and actions the refreshed status', () => {
    renderCombined()

    expect(screen.getByTestId('post-header')).toHaveTextContent(
      'Processing run…'
    )

    act(() => publishRefreshedStatus(refreshedStatus))

    expect(screen.getByTestId('post-header')).toHaveTextContent('Morning run')
    expect(screen.getByTestId('actions')).toHaveTextContent('Morning run')
    expect(
      within(screen.getByTestId('collapsible-content')).getByText('Morning run')
    ).toBeInTheDocument()
  })
})
