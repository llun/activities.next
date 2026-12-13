/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { useReactionState } from '@/lib/components/posts/useReactionState'
import type { ActorProfile } from '@/lib/types/domain/actor'
import { StatusNote, StatusType } from '@/lib/types/domain/status'
import { BLUESKY_REPLY_DISABLED_MESSAGE } from '@/lib/utils/blueskyText'

import { Actions } from './actions'
import type { PostMenuExtraItem } from './post-menu'
import { preloadReactionPicker } from './reaction-button'

vi.mock('./reaction-button', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./reaction-button')>()),
  preloadReactionPicker: vi.fn()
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
  updateStatusInteractionPolicy: vi.fn(),
  getRelationship: vi.fn().mockResolvedValue(null),
  mute: vi.fn(),
  unmute: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  createReport: vi.fn(),
  reactToStatus: vi.fn(),
  unreactFromStatus: vi.fn(),
  getCustomEmojis: vi.fn().mockResolvedValue([])
}))

const currentTime = new Date('2026-04-26T10:00:00.000Z').getTime()

const actor: ActorProfile = {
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
}

const status: StatusNote = {
  id: 'https://activities.local/users/llun/statuses/post-1',
  actorId: actor.id,
  actor,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://activities.local/@llun/post-1',
  text: 'A ride',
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

// jsdom has no ResizeObserver and lays nothing out, so stand one in that
// reports the width the test chooses — the row measures its own container
// rather than the viewport, which is what decides compact vs. full.
const observeWidth = (width: number) => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(
        private readonly callback: (entries: ResizeObserverEntry[]) => void
      ) {}
      observe(target: Element) {
        this.callback([
          {
            target,
            contentRect: { width } as DOMRectReadOnly
          } as ResizeObserverEntry
        ])
      }
      unobserve() {}
      disconnect() {}
    }
  )
}

const gearItem: PostMenuExtraItem = {
  key: 'change-gear',
  icon: <span />,
  label: 'Change gear',
  items: [
    { key: 'gear-bike', label: 'Moots', checked: true, onSelect: vi.fn() },
    { key: 'no-gear', label: 'No gear', checked: false, onSelect: vi.fn() }
  ]
}

// A thin harness so the row gets the same `ReactionState` a real surface hands
// it — the hook has to run inside a component.
const ActionsHarness = ({
  extraMenuItems,
  isPinned,
  onReply = vi.fn(),
  target = status
}: {
  extraMenuItems?: PostMenuExtraItem[]
  isPinned?: boolean
  target?: StatusNote
  onReply?: () => void
}) => {
  const reactionState = useReactionState({
    currentActor: actor,
    status: target
  })
  return (
    <Actions
      host="activities.local"
      currentActor={actor}
      currentTime={currentTime}
      status={target}
      onReply={onReply}
      onQuote={vi.fn()}
      showActions
      editable
      reactionState={reactionState}
      extraMenuItems={extraMenuItems}
      isPinned={isPinned}
      onShowAttachment={vi.fn()}
    />
  )
}

const openMenu = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), {
    key: 'ArrowDown'
  })
  return screen.findByRole('menu')
}

describe('Actions', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  describe('reaction picker preload', () => {
    it('preloads the picker chunk when the compact ⋯ menu opens', async () => {
      observeWidth(320)
      render(<ActionsHarness />)
      expect(preloadReactionPicker).not.toHaveBeenCalled()

      await openMenu()
      expect(preloadReactionPicker).toHaveBeenCalledTimes(1)
    })

    it('leaves it to the trigger when the row is full width', async () => {
      observeWidth(900)
      render(<ActionsHarness />)

      await openMenu()
      expect(preloadReactionPicker).not.toHaveBeenCalled()
    })
  })

  describe('a Bluesky post', () => {
    const blueskyAuthor: ActorProfile = {
      ...actor,
      id: `https://bsky.app/profile/did:plc:${'a'.repeat(24)}`,
      username: 'river.bsky.social',
      domain: 'bsky.app',
      name: 'River'
    }
    const blueskyPost: StatusNote = {
      ...status,
      id: `${blueskyAuthor.id}/post/3k`,
      url: `${blueskyAuthor.id}/post/3k`,
      actorId: blueskyAuthor.id,
      actor: blueskyAuthor,
      isLocalActor: false,
      network: 'bluesky'
    }
    const rowButtons = () =>
      within(screen.getByRole('group', { name: 'Post actions' }))
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? '')

    it('offers reply, repost, like, bookmark and the menu while hiding react and quote', async () => {
      observeWidth(900)
      render(<ActionsHarness target={blueskyPost} />)

      expect(rowButtons()).toEqual([
        'Reply to post',
        'Repost',
        'Like',
        'Save post',
        'More actions'
      ])
      const menu = await openMenu()
      expect(
        within(menu).queryByRole('menuitem', { name: 'Quote post' })
      ).not.toBeInTheDocument()
      expect(
        within(menu).queryByRole('menuitem', { name: /Mention/ })
      ).not.toBeInTheDocument()
      expect(
        within(menu).getByRole('menuitem', { name: 'Open original' })
      ).toBeInTheDocument()
    })

    it('explains a limited reply without opening the composer from the row or menu', async () => {
      observeWidth(900)
      const onReply = vi.fn()
      render(
        <ActionsHarness
          target={{ ...blueskyPost, blueskyReplyDisabled: true }}
          onReply={onReply}
        />
      )
      const button = screen.getByRole('button', {
        name: 'Replies are limited on Bluesky'
      })
      expect(button).toHaveAttribute('aria-disabled', 'true')
      button.focus()
      expect(button).toHaveFocus()
      expect(button).toHaveClass('opacity-50')
      fireEvent.click(button)
      // A neutral note, not a red error: nothing failed.
      const note = screen.getByTestId('reply-error')
      expect(note).toHaveAttribute('role', 'status')
      expect(note).toHaveClass('text-muted-foreground')
      expect(note).toHaveTextContent(BLUESKY_REPLY_DISABLED_MESSAGE)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      const menu = await openMenu()
      expect(
        within(menu).queryByRole('menuitem', { name: /reply|mention/i })
      ).not.toBeInTheDocument()
      expect(onReply).not.toHaveBeenCalled()
    })

    it('keeps reacting out of the compact menu', async () => {
      observeWidth(320)
      render(<ActionsHarness target={blueskyPost} />)

      const menu = await openMenu()
      expect(
        within(menu).queryByRole('menuitem', { name: 'React to post' })
      ).not.toBeInTheDocument()
      expect(
        within(menu).getByRole('menuitem', { name: 'Save post' })
      ).toBeInTheDocument()
    })

    it('still offers every action including react on an ActivityPub post', async () => {
      observeWidth(900)
      render(<ActionsHarness />)

      expect(rowButtons()).toEqual([
        'Reply to post',
        'Repost',
        'No likes on your post yet',
        'Save post',
        'Add reaction',
        'More actions'
      ])
    })
  })

  describe('pinned posts', () => {
    it('tells the ⋯ menu a post shown as pinned is pinned', async () => {
      observeWidth(900)
      render(<ActionsHarness isPinned />)

      const menu = await openMenu()
      expect(
        within(menu).getByRole('menuitem', { name: 'Unpin from profile' })
      ).not.toHaveAttribute('aria-disabled', 'true')
    })
  })

  describe('extraMenuItems', () => {
    it('hands a surface-specific item to the shared ⋯ menu', async () => {
      observeWidth(900)
      render(<ActionsHarness extraMenuItems={[gearItem]} />)

      const menu = await openMenu()
      expect(
        within(menu).getByRole('menuitem', { name: 'Change gear' })
      ).toBeInTheDocument()
      // It can only ADD: the menu's own items are all still there.
      expect(
        within(menu).getByRole('menuitem', { name: 'Edit post' })
      ).toBeInTheDocument()
      expect(
        within(menu).getByRole('menuitem', { name: 'Delete post' })
      ).toBeInTheDocument()
    })

    it('leaves the menu unchanged when a surface adds nothing', async () => {
      observeWidth(900)
      render(<ActionsHarness />)

      const menu = await openMenu()
      expect(
        within(menu).queryByRole('menuitem', { name: 'Change gear' })
      ).not.toBeInTheDocument()
      expect(
        within(menu).getByRole('menuitem', { name: 'Edit post' })
      ).toBeInTheDocument()
    })

    it('keeps the row’s own displaced actions nearest the row it came from', async () => {
      // Under 400px the row hands bookmark and react to the menu. Those are
      // buttons that were in the row a moment ago, so they stay above a
      // surface's own additions.
      observeWidth(320)
      render(<ActionsHarness extraMenuItems={[gearItem]} />)

      const menu = await openMenu()
      await waitFor(() =>
        expect(
          within(menu).getByRole('menuitem', { name: 'React to post' })
        ).toBeInTheDocument()
      )
      const labels = within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
      expect(labels.slice(0, 3)).toEqual([
        'React to post',
        'Save post',
        'Change gear'
      ])
    })
  })
})
