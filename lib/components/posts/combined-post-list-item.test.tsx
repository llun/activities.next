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
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/'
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

  it('lifts the compact part-header buttons over the body, not their row', () => {
    // The 44px touch target of a compact button reaches 10px past its 24px
    // row; the button lifts itself over the positioned body below. The row,
    // or any wrapper between a button and its part, that became a stacking
    // context would trap the row's edit history panel under the next part's
    // header.
    const first: StatusNote = {
      ...status,
      id: 'https://activities.local/users/llun/statuses/part-1',
      text: 'First part'
    }
    const second: StatusNote = {
      ...status,
      id: 'https://activities.local/users/llun/statuses/part-2',
      text: 'Second part',
      edits: [{ text: 'Earlier', createdAt: currentTime - 1000 }]
    }
    render(
      <CombinedPostListItem
        parts={[
          { status: first, insets: [] },
          { status: second, insets: [] }
        ]}
        rowIds={[first.id, second.id]}
        host="activities.local"
        currentTime={currentTime}
        currentActor={status.actor ?? undefined}
        showActions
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

    const buttons = [
      screen.getByRole('button', {
        name: /^Edited, show edit history of part 2 of 2/
      }),
      screen.getByRole('button', { name: / on part 2 of 2$/ }),
      screen.getByRole('button', { name: /^More actions for part 2 of 2/ })
    ]
    for (const button of buttons) {
      expect(button).toHaveClass('relative', 'z-[1]', 'pointer-coarse:-my-2.5')
    }
    expect(buttons[2]).toHaveClass('pointer-coarse:size-11')

    // The usual ways a class makes a stacking context (a z-index or isolation,
    // plain, variant-prefixed, negative, important or arbitrary; opacity, a
    // transform, will-change, containment, sticky or fixed) on the way from a
    // button up to its part would trap the panel. Filters, blends, masks and
    // inline styles are not checked.
    const stacking =
      /(^|[\s:])!?(-?z-|isolate(\s|$)|\[(z-index|isolation):|opacity-(?!100\b)|-?(translate|scale|rotate|skew)-|transform(\s|$)|will-change-|contain-|sticky(\s|$)|fixed(\s|$))/
    const part = buttons[0].closest('[data-open-row]') as HTMLElement
    expect(part).not.toBeNull()
    for (const button of buttons) {
      expect(part).toContainElement(button)
      for (
        let element: HTMLElement | null = button.parentElement;
        element && element !== part.parentElement;
        element = element.parentElement
      ) {
        expect(element.className).not.toMatch(stacking)
      }
    }
  })
})
