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

import { deleteStatus } from '@/lib/client'
import { getBlueskyAccount } from '@/lib/client/blueskyAccount'
import {
  resetBlueskyAccountStore,
  setLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import { ActorProfile } from '@/lib/types/domain/actor'
import { StatusNote, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { BLUESKY_EDIT_WINDOW_MS } from '@/lib/utils/blueskyEditEligibility'

import { PostMenu } from './post-menu'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() })
}))

vi.mock('@/lib/client', () => ({
  getRelationship: vi.fn().mockResolvedValue(null),
  getStatusById: vi.fn().mockResolvedValue(null),
  getBookmarkFolders: vi.fn().mockResolvedValue([]),
  pinStatus: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
  unpinStatus: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
  mute: vi.fn(),
  unmute: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  createReport: vi.fn(),
  deleteStatus: vi.fn().mockResolvedValue(true),
  setStatusBookmarkFolder: vi.fn(),
  updateStatusVisibility: vi.fn(),
  updateStatusInteractionPolicy: vi.fn()
}))

vi.mock('@/lib/client/blueskyAccount', () => ({
  getBlueskyAccount: vi.fn().mockResolvedValue(null)
}))

const VIEWER_ID = 'https://activities.local/users/llun'
const OWN_DID = 'did:plc:ownbsky1234567890abcdefg'
const OTHER_DID = 'did:plc:otherbsky1234567890abcde'
const now = new Date('2026-11-24T07:00:00.000Z').getTime()

const makeBlueskyStatus = (
  did: string,
  handle: string,
  extra: Partial<StatusNote> = {}
): StatusNote => {
  const actorId = `https://bsky.app/profile/${did}`
  const actor: ActorProfile = {
    id: actorId,
    username: handle,
    domain: 'bsky.app',
    name: handle,
    followersUrl: `${actorId}/followers`,
    inboxUrl: `${actorId}/inbox`,
    sharedInboxUrl: 'https://bsky.app/inbox',
    followingCount: 0,
    followersCount: 0,
    statusCount: 0,
    lastStatusAt: null,
    createdAt: now
  }
  return {
    id: `${actorId}/post/3kpost1`,
    actorId,
    actor,
    to: [ACTIVITY_STREAM_PUBLIC],
    cc: [],
    edits: [],
    isLocalActor: false,
    network: 'bluesky',
    createdAt: now,
    updatedAt: now,
    type: StatusType.enum.Note,
    url: `${actorId}/post/3kpost1`,
    text: '<p>Bluesky post</p>',
    summary: null,
    reply: '',
    replies: [],
    actorAnnounceStatusId: null,
    isActorLiked: false,
    isActorBookmarked: false,
    totalLikes: 0,
    totalShares: 0,
    attachments: [],
    tags: [],
    ...extra
  }
}

// The viewer's own post while Bluesky may still take its one edit.
const editableNow = (extra: Partial<StatusNote> = {}) =>
  makeBlueskyStatus(OWN_DID, 'me.bsky.social', {
    blueskyOwnEdit: {
      editWindowStart: now,
      editState: null,
      editReason: null
    },
    ...extra
  })

const linkedAccount = {
  did: OWN_DID,
  handle: 'me.bsky.social',
  pdsUrl: 'https://bsky.social',
  authType: 'oauth' as const,
  domainHandle: false,
  sessionActive: true,
  fullAccess: false,
  missingModeration: false,
  moderationAllowed: true,
  lastSyncedAt: null,
  homePaused: false,
  syncError: null,
  crosspostByDefault: true
}

const openMenu = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), {
    key: 'ArrowDown'
  })
  return screen.findByRole('menu')
}

describe('PostMenu for Bluesky posts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBlueskyAccountStore()
    vi.mocked(getBlueskyAccount).mockResolvedValue(null)
  })

  afterEach(() => {
    cleanup()
    resetBlueskyAccountStore()
  })

  it('offers Quote post on a Bluesky post only once the viewer has a linked Bluesky account', async () => {
    const otherPost = makeBlueskyStatus(OTHER_DID, 'other.bsky.social')
    const onQuote = vi.fn()
    const { unmount } = render(
      <PostMenu
        status={otherPost}
        isOwner={false}
        canEdit={false}
        viewerId={VIEWER_ID}
        onQuote={onQuote}
      />
    )
    await openMenu()
    await waitFor(() => expect(getBlueskyAccount).toHaveBeenCalled())
    expect(
      screen.queryByRole('menuitem', { name: 'Quote post' })
    ).not.toBeInTheDocument()
    unmount()

    resetBlueskyAccountStore()
    vi.mocked(getBlueskyAccount).mockResolvedValue({
      oauthAvailable: true,
      account: linkedAccount,
      instanceHandle: null
    })
    render(
      <PostMenu
        status={otherPost}
        isOwner={false}
        canEdit={false}
        viewerId={VIEWER_ID}
        onQuote={onQuote}
      />
    )
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Quote post' }))
    expect(onQuote).toHaveBeenCalledWith(otherPost)
  })

  it('shows Delete post and hides Edit, Mute, Block, and Report for the viewer own Bluesky post', async () => {
    const ownBlueskyStatus = makeBlueskyStatus(OWN_DID, 'me.bsky.social')
    vi.mocked(getBlueskyAccount).mockResolvedValue({
      oauthAvailable: true,
      account: {
        did: OWN_DID,
        handle: 'me.bsky.social',
        pdsUrl: 'https://bsky.social',
        authType: 'oauth',
        domainHandle: false,
        sessionActive: true,
        fullAccess: false,
        missingModeration: false,
        moderationAllowed: true,
        lastSyncedAt: null,
        homePaused: false,
        syncError: null,
        crosspostByDefault: true
      },
      instanceHandle: null
    })
    const onPostDeleted = vi.fn()

    render(
      <PostMenu
        status={ownBlueskyStatus}
        isOwner={false}
        canEdit={false}
        viewerId={VIEWER_ID}
        onPostDeleted={onPostDeleted}
      />
    )

    await openMenu()

    await waitFor(() => {
      expect(
        screen.getByRole('menuitem', { name: 'Delete post' })
      ).toBeInTheDocument()
    })
    expect(
      screen.queryByRole('menuitem', { name: 'Edit post' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Report post' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: /Mute/i })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: /Block/i })
    ).not.toBeInTheDocument()

    // Confirming Delete invokes DELETE /api/v1/statuses/:id via deleteStatus.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete post' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    await waitFor(() => {
      expect(deleteStatus).toHaveBeenCalledWith({
        statusId: ownBlueskyStatus.id
      })
      expect(onPostDeleted).toHaveBeenCalledWith(ownBlueskyStatus)
    })
  })

  it('does not show Delete for another user Bluesky post', async () => {
    const otherBlueskyStatus = makeBlueskyStatus(OTHER_DID, 'other.bsky.social')
    setLinkedBlueskyAccount(VIEWER_ID, {
      did: OWN_DID,
      handle: 'me.bsky.social',
      pdsUrl: 'https://bsky.social',
      authType: 'oauth',
      domainHandle: false,
      sessionActive: true,
      fullAccess: false,
      missingModeration: false,
      moderationAllowed: true,
      lastSyncedAt: null,
      homePaused: false,
      syncError: null,
      crosspostByDefault: true
    })

    render(
      <PostMenu
        status={otherBlueskyStatus}
        isOwner={false}
        canEdit={false}
        viewerId={VIEWER_ID}
      />
    )

    await openMenu()

    expect(
      screen.queryByRole('menuitem', { name: 'Delete post' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('menuitem', { name: 'Report post' })
    ).toBeInTheDocument()
  })

  it('names the Bluesky account in the Block and Mute dialogs', async () => {
    const otherBlueskyStatus = makeBlueskyStatus(OTHER_DID, 'other.bsky.social')
    setLinkedBlueskyAccount(VIEWER_ID, linkedAccount)
    render(
      <PostMenu
        status={otherBlueskyStatus}
        isOwner={false}
        canEdit={false}
        viewerId={VIEWER_ID}
      />
    )

    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: /^Block/ }))
    expect(
      await screen.findByText(
        'This also blocks @other.bsky.social on Bluesky from your linked account. Blocks are public on Bluesky.'
      )
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: /^Mute/ }))
    expect(
      await screen.findByText(
        'This also mutes @other.bsky.social on Bluesky from your linked account. Mutes are private on Bluesky.'
      )
    ).toBeInTheDocument()
  })

  describe('Edit post on the viewer’s own Bluesky post', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      vi.setSystemTime(now)
      vi.mocked(getBlueskyAccount).mockResolvedValue({
        oauthAvailable: true,
        account: linkedAccount,
        instanceHandle: null
      })
      setLinkedBlueskyAccount(VIEWER_ID, linkedAccount)
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const editItem = () => screen.queryByRole('menuitem', { name: 'Edit post' })

    const renderMenu = async (status: StatusNote, onEdit = vi.fn()) => {
      render(
        <PostMenu
          status={status}
          isOwner={false}
          canEdit={false}
          viewerId={VIEWER_ID}
          onEdit={onEdit}
        />
      )
      await openMenu()
      // The linked account the own-post items depend on loads on open.
      await act(async () => {})
      return onEdit
    }

    it('offers it in the post’s first five minutes', async () => {
      const status = editableNow()
      const onEdit = await renderMenu(status)

      const item = await screen.findByRole('menuitem', { name: 'Edit post' })
      fireEvent.click(item as HTMLElement)
      expect(onEdit).toHaveBeenCalledWith(status)
    })

    it('stops offering it once the window is over', async () => {
      await renderMenu(
        editableNow({
          blueskyOwnEdit: {
            editWindowStart: now - BLUESKY_EDIT_WINDOW_MS - 1,
            editState: null,
            editReason: null
          }
        })
      )

      expect(editItem()).not.toBeInTheDocument()
    })

    it('stops offering it after Bluesky took its one edit', async () => {
      await renderMenu(
        editableNow({
          blueskyOwnEdit: {
            editWindowStart: now,
            editState: 'shown',
            editReason: null
          }
        })
      )

      expect(editItem()).not.toBeInTheDocument()
    })

    it('stops offering it once the post was edited here', async () => {
      await renderMenu(
        editableNow({ edits: [{ text: 'An edit', createdAt: now }] })
      )

      expect(editItem()).not.toBeInTheDocument()
    })

    it('offers nothing on another account’s Bluesky post', async () => {
      await renderMenu(
        makeBlueskyStatus(OTHER_DID, 'other.bsky.social', {
          blueskyOwnEdit: {
            editWindowStart: now,
            editState: null,
            editReason: null
          }
        })
      )

      expect(editItem()).not.toBeInTheDocument()
    })
  })

  it('hides Edit post on Bluesky posts even when isOwner and canEdit are true', async () => {
    const ownBlueskyStatus = makeBlueskyStatus(OWN_DID, 'me.bsky.social')

    render(
      <PostMenu
        status={ownBlueskyStatus}
        isOwner
        canEdit
        viewerId={VIEWER_ID}
      />
    )

    await openMenu()

    expect(
      screen.queryByRole('menuitem', { name: 'Edit post' })
    ).not.toBeInTheDocument()
  })
})
