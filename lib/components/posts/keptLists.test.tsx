/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FC } from 'react'

import {
  bookmarkStatus,
  deleteStatus,
  likeStatus,
  reactToStatus,
  repostStatus,
  undoRepostStatus,
  votePoll
} from '@/lib/client'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import {
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import { createListedStatus } from '@/lib/testing/statusRows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import {
  type Status,
  type StatusAnnounce,
  type StatusNote,
  type StatusPoll,
  StatusType
} from '@/lib/types/domain/status'

import { BookmarkButton } from './actions/bookmark-button'
import { LikeButton } from './actions/like-button'
import { DeleteDialog } from './actions/post-menu-dialogs'
import { RepostButton } from './actions/repost-button'
import { useBookmarkState } from './actions/useBookmarkState'
import { readListPlace, saveListPlace } from './listPlaces'
import { Poll } from './poll'
import { useKeepListPlace, useRestoredListPlace } from './useListPlace'
import { useReactionState } from './useReactionState'

// What the viewer does to a post on its own page reaches the lists kept for
// Back.

vi.mock('@/lib/client', () => ({
  block: vi.fn(),
  bookmarkStatus: vi.fn(),
  deleteStatus: vi.fn(),
  likeStatus: vi.fn(),
  mute: vi.fn(),
  reactToStatus: vi.fn(),
  repostStatus: vi.fn(),
  undoBookmarkStatus: vi.fn(),
  undoLikeStatus: vi.fn(),
  undoRepostStatus: vi.fn(),
  unreactFromStatus: vi.fn(),
  votePoll: vi.fn()
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() })
}))

const viewer = { id: 'https://local.example/users/viewer' } as ActorProfile
const post = createListedStatus('post')
const other = createListedStatus('other')

const keep = (...statuses: Status[]) =>
  saveListPlace('entry', 'list', {
    viewerId: viewer.id,
    feeds: { main: { statuses, cursor: null } },
    state: null,
    scroll: { scrollY: 0, anchors: [] }
  })
const getKept = () =>
  readListPlace('entry', 'list', viewer.id)?.feeds.main.statuses

const click = (name: RegExp | string) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })

const createPoll = () =>
  ({
    ...post,
    type: StatusType.enum.Poll,
    pollType: 'oneOf',
    endAt: Date.now() + 60_000,
    choices: ['Yes', 'No'].map((title) => ({
      statusId: post.id,
      title,
      totalVotes: 0,
      createdAt: 0,
      updatedAt: 0
    }))
  }) as unknown as StatusPoll

describe('lists kept for Back', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    forgetListPlaces()
    keep(post, other)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('follow a like', async () => {
    vi.mocked(likeStatus).mockResolvedValue(true)
    render(<LikeButton currentActor={viewer} status={post} />)
    await click('Like')
    expect(getKept()).toEqual([
      { ...post, isActorLiked: true, totalLikes: 1 },
      other
    ])
  })

  it('count a like once when the list had it already', async () => {
    const liked = { ...post, isActorLiked: true, totalLikes: 1 }
    keep(liked)
    vi.mocked(likeStatus).mockResolvedValue(true)
    render(<LikeButton currentActor={viewer} status={post} />)
    await click('Like')
    expect(getKept()).toEqual([liked])
  })

  it('stay as they were when the like fails', async () => {
    vi.mocked(likeStatus).mockResolvedValue(false)
    render(<LikeButton currentActor={viewer} status={post} />)
    await click('Like')
    expect(getKept()).toEqual([post, other])
  })

  it('follow a save', async () => {
    vi.mocked(bookmarkStatus).mockResolvedValue(true)
    const Save: FC = () => (
      <BookmarkButton state={useBookmarkState({ status: post })} />
    )
    render(<Save />)
    await click('Save post')
    expect(getKept()?.[0]).toMatchObject({ isActorBookmarked: true })
  })

  it('follow a repost, and drop its row when it is undone', async () => {
    vi.mocked(repostStatus).mockResolvedValue({ statusId: 'repost-1' })
    vi.mocked(undoRepostStatus).mockResolvedValue({ statusId: post.id })
    const view = render(<RepostButton currentActor={viewer} status={post} />)
    await click('Repost')
    expect(getKept()?.[0]).toMatchObject({
      actorAnnounceStatusId: 'repost-1',
      totalShares: 1
    })
    view.unmount()

    const reposted: StatusNote = {
      ...post,
      actorAnnounceStatusId: 'repost-1',
      totalShares: 1
    }
    const row: StatusAnnounce = {
      ...createListedStatus('row'),
      id: 'repost-1',
      type: StatusType.enum.Announce,
      originalStatus: reposted
    }
    keep(row, reposted)
    render(<RepostButton currentActor={viewer} status={reposted} />)
    await click(/^Undo repost/)
    expect(getKept()).toEqual([post])
  })

  it('leave out a deleted post', async () => {
    vi.mocked(deleteStatus).mockResolvedValue(true)
    render(<DeleteDialog open onOpenChange={() => {}} status={post} />)
    await click('Delete')
    expect(getKept()).toEqual([other])
  })

  it('follow a reaction', async () => {
    const reactions = [{ name: '🎉', count: 1, me: true }]
    vi.mocked(reactToStatus).mockResolvedValue({ ok: true, reactions } as never)
    const React: FC = () => {
      const { toggle } = useReactionState({
        currentActor: viewer,
        status: post
      })
      return (
        <button type="button" onClick={() => void toggle('🎉')}>
          React
        </button>
      )
    }
    render(<React />)
    await click('React')
    expect(getKept()?.[0]).toMatchObject({ reactions })
  })

  it('follow a vote', async () => {
    const poll = createPoll()
    keep(poll)
    vi.mocked(votePoll).mockResolvedValue(undefined as never)
    render(
      <Poll status={poll} currentTime={Date.now()} currentActorId={viewer.id} />
    )
    fireEvent.click(screen.getByRole('radio', { name: 'No' }))
    await click('Vote')
    expect(getKept()?.[0]).toMatchObject({
      voted: true,
      ownVotes: [1],
      choices: [{ totalVotes: 0 }, { totalVotes: 1 }]
    })
  })
})

// The repost button and the poll keep what they changed to themselves, so a
// list that saved its own posts as they are would bring the old ones back.
describe('a list left after a change made in it', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    forgetListPlaces()
    window.scrollTo = vi.fn()
  })

  afterEach(() => {
    cleanup()
    uninstallFakeNavigation()
    vi.useRealTimers()
  })

  const List: FC<{ statuses: Status[] }> = ({ statuses }) => {
    const restored = useRestoredListPlace<null>('list', viewer.id)
    const feed = restored?.feeds.main ?? {
      statuses,
      cursor: statuses.at(-1)?.id ?? null
    }
    useKeepListPlace({
      listKey: 'list',
      viewerId: viewer.id,
      getContent: () => ({ feeds: { main: feed }, state: null })
    })
    return feed.statuses.map((status) => (
      <div key={status.id} data-testid={status.id}>
        <RepostButton currentActor={viewer} status={status} />
        {status.type === StatusType.enum.Poll ? (
          <Poll
            status={status}
            currentTime={Date.now()}
            currentActorId={viewer.id}
          />
        ) : null}
      </div>
    ))
  }

  /** Changes the list, opens a post from it and comes back. */
  const changeAndReturn = async (
    statuses: Status[],
    change: () => Promise<void>
  ) => {
    const navigation = installFakeNavigation('/list')
    const { unmount } = render(<List statuses={statuses} />)
    await change()
    act(() => {
      navigation.push('/post')
      unmount()
    })
    act(() => navigation.go(-1))
    render(<List statuses={statuses} />)
  }

  it('shows a repost made in it', async () => {
    vi.mocked(repostStatus).mockResolvedValue({ statusId: 'repost-1' })
    await changeAndReturn([post], () => click('Repost'))
    expect(
      screen.getByRole('button', { name: 'Undo repost, 1 repost' })
    ).not.toBeNull()
  })

  it('shows a vote made in it', async () => {
    vi.mocked(votePoll).mockResolvedValue(undefined as never)
    await changeAndReturn([createPoll()], async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'No' }))
      await click('Vote')
    })
    expect(screen.queryByRole('button', { name: 'Vote' })).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('leaves out the row of a repost undone in it', async () => {
    vi.mocked(undoRepostStatus).mockResolvedValue({ statusId: post.id })
    const row: StatusAnnounce = {
      ...createListedStatus('row'),
      id: 'repost-1',
      type: StatusType.enum.Announce,
      originalStatus: { ...post, actorAnnounceStatusId: 'repost-1' }
    }
    // The row is last, where Load more continues from.
    await changeAndReturn([other, row], () => click(/^Undo repost/))
    expect(screen.getByTestId(other.id)).not.toBeNull()
    expect(screen.queryByTestId('repost-1')).toBeNull()
  })
})
