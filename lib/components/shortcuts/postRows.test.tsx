/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, waitFor } from '@testing-library/react'
import { ReactElement } from 'react'

import {
  BASE_TIME,
  createMockAnnounce,
  createMockNote,
  mockAlice,
  mockBob
} from '@/lib/components/posts/__fixtures__/timeline-context'
import { CombinedPostListItem } from '@/lib/components/posts/combined-post-list-item'
import { SelfThreadRun } from '@/lib/components/posts/self-thread-run'
import { StatusThread } from '@/lib/components/posts/status-thread'
import { TimelineFeed } from '@/lib/components/posts/timeline-feed'
import { PostModerationProvider } from '@/lib/components/preferences/PostModerationContext'

import { stopAndPressEnter } from './stopAndPressEnter.testUtils'

const mockPush = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, refresh: vi.fn() }),
  usePathname: () => '/'
}))
vi.mock('@/lib/utils/getStatusDetailPathClient', () => ({
  getStatusDetailPathClient: async ({ id }: { id: string }) => `/open/${id}`
}))

const host = 'activities.local'
const currentTime = BASE_TIME + 7_200_000

const makePart = (name: string) =>
  createMockNote({
    id: `https://activities.local/users/alice/statuses/${name}`,
    actor: mockAlice,
    actorId: mockAlice.id,
    text: `Text of ${name}`,
    createdAt: BASE_TIME
  })
const first = makePart('first')
const second = makePart('second')

const onOpenStatus = vi.fn()
const runProps = {
  parts: [
    { status: first, insets: [] },
    { status: second, insets: [] }
  ],
  host,
  currentTime,
  canCompose: false,
  activeComposer: null,
  openReply: vi.fn(),
  openQuote: vi.fn(),
  openEdit: vi.fn(),
  close: vi.fn(),
  onOpenStatus,
  onShowMedia: vi.fn()
}

// Every kind of post row, from the component that draws it. Notifications and
// the activity page have theirs beside their own components.
describe('post rows as stops for j and k', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const expectOpens = async (
    element: ReactElement,
    { stops, name, opens }: { stops: number; name: RegExp; opens: string }
  ) => {
    render(element)
    const { row, enterTaken } = await stopAndPressEnter(stops)
    expect(row).toHaveAccessibleName(name)
    expect(enterTaken).toBe(true)
    expect(onOpenStatus).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: opens })
    )
    return row
  }

  it('a combined thread, read out with its first post', async () => {
    const row = await expectOpens(
      <CombinedPostListItem
        {...runProps}
        rowIds={[first.id, second.id]}
        onShowSeparate={vi.fn()}
      />,
      { stops: 1, name: /^Thread by Alice Smith, 2 posts$/, opens: first.id }
    )
    expect(row).toHaveAccessibleDescription('Text of first')
  })

  it.each([
    ['a content warning', 'Spoilers', 'Sensitive content — Spoilers'],
    ['no warning', null, 'Text of first']
  ])(
    'a combined thread whose first post has %s, never by a reply or a later part',
    async (_, summary, description) => {
      render(
        <CombinedPostListItem
          {...runProps}
          parts={[
            {
              status: { ...first, summary },
              insets: [makePart('inset')]
            },
            { status: second, insets: [] }
          ]}
          rowIds={[first.id, second.id]}
          onShowSeparate={vi.fn()}
        />
      )
      const { row } = await stopAndPressEnter()
      expect(row).toHaveAccessibleDescription(description)
    }
  )

  it('a single post behind a content warning', async () => {
    render(
      <StatusThread
        host={host}
        status={{ ...first, summary: 'Spoilers' }}
        currentTime={currentTime}
      />
    )
    const { row } = await stopAndPressEnter()
    expect(row).toHaveAccessibleDescription('Sensitive content — Spoilers')
  })

  it('a hidden reply the thread line joins, by its own line only', async () => {
    const reply = {
      ...second,
      reply: first.id,
      actor: mockBob,
      actorId: mockBob.id
    }
    const answer = {
      ...makePart('answer'),
      reply: reply.id,
      blueskyLabels: [{ val: '!hide', src: 'moderation' as const }]
    }
    render(
      <PostModerationProvider actorId="https://activities.local/users/carol">
        <StatusThread
          host={host}
          status={first}
          descendants={[reply, answer]}
          currentTime={currentTime}
        />
      </PostModerationProvider>
    )
    const { row } = await stopAndPressEnter(3)
    expect(row).toHaveTextContent('Replying to')
    expect(row).toHaveAccessibleName('Reply hidden by your Bluesky settings')
  })

  it('a later part of a self thread', async () => {
    const row = await expectOpens(<SelfThreadRun {...runProps} />, {
      stops: 2,
      name: /2 of 2/,
      opens: second.id
    })
    expect(row).toHaveAccessibleDescription('Text of second')
  })

  it.each([0, 1])('the opened part of a self thread (%i)', async (index) => {
    render(<SelfThreadRun {...runProps} openedPartIndex={index} />)
    const { row, enterTaken } = await stopAndPressEnter(index + 1)
    expect(row).toHaveAttribute('aria-current', 'location')
    expect(row).toHaveAccessibleName('Post by Alice Smith, about 2 hours ago')
    expect(enterTaken).toBe(false)
  })

  it('the opened post, by its author and text', async () => {
    render(
      <StatusThread host={host} status={first} currentTime={currentTime} />
    )
    const { row, enterTaken } = await stopAndPressEnter()
    expect(row).toHaveAccessibleName('Post by Alice Smith, about 2 hours ago')
    expect(row).toHaveAccessibleDescription('Text of first')
    // Nothing to open: Enter stays the browser's.
    expect(enterTaken).toBe(false)
  })

  it('a post the reader hides, without naming its author', async () => {
    render(
      <PostModerationProvider actorId="https://activities.local/users/bob">
        <StatusThread
          host={host}
          status={{
            ...first,
            blueskyLabels: [{ val: '!hide', src: 'moderation' }]
          }}
          currentTime={currentTime}
        />
      </PostModerationProvider>
    )
    const { row, enterTaken } = await stopAndPressEnter()
    expect(row).toHaveAccessibleName('Post hidden by your Bluesky settings')
    expect(enterTaken).toBe(false)
  })

  it('each repost in the carousel', async () => {
    // A carousel takes more than ten posts.
    const reposts = Array.from({ length: 11 }, (_, index) =>
      createMockAnnounce({
        id: `https://activities.local/users/booster/statuses/${index}`,
        originalStatus: makePart(`original-${index}`)
      })
    )
    render(
      <TimelineFeed
        host={host}
        currentTime={currentTime}
        statuses={reposts}
        readingGroupBoosts
      />
    )
    expect(
      screen.getByRole('region', { name: 'Reposts carousel' })
    ).toBeInTheDocument()
    const { row, enterTaken } = await stopAndPressEnter(2)
    expect(row).toHaveAttribute('data-post-row', reposts[1].id)
    expect(row).toHaveAccessibleName(/^Open post by Alice Smith/)
    expect(enterTaken).toBe(true)
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledExactlyOnceWith(`/open/${reposts[1].id}`)
    )
  })
})
