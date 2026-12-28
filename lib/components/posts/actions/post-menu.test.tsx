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
  waitFor,
  within
} from '@testing-library/react'

import {
  block,
  createReport,
  deleteStatus,
  getRelationship,
  getStatusById,
  getTranslationLanguages,
  mute,
  pinStatus,
  translateStatus,
  unblock,
  unmute,
  unpinStatus,
  updateStatusInteractionPolicy,
  updateStatusVisibility
} from '@/lib/client'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import { readListPlace, saveListPlace } from '@/lib/components/posts/listPlaces'
import { TranslationProvider } from '@/lib/components/posts/translation-context'
import { ActorProfile } from '@/lib/types/domain/actor'
import { StatusNote, StatusType } from '@/lib/types/domain/status'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { VISIBILITY_HINTS } from '@/lib/utils/visibilityText'

import { PostMenu, type PostMenuExtraSubmenuItem } from './post-menu'

const refresh = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh })
}))

vi.mock('@/lib/client', () => ({
  getRelationship: vi.fn().mockResolvedValue(null),
  getStatusById: vi.fn().mockResolvedValue(null),
  pinStatus: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
  unpinStatus: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
  mute: vi.fn(),
  unmute: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  createReport: vi.fn(),
  deleteStatus: vi.fn(),
  updateStatusVisibility: vi.fn(),
  updateStatusInteractionPolicy: vi.fn(),
  getTranslationCapability: vi.fn().mockResolvedValue({
    enabled: true,
    defaultLanguage: 'en'
  }),
  getTranslationLanguages: vi.fn().mockResolvedValue({
    en: ['de', 'es']
  }),
  translateStatus: vi.fn()
}))

const currentTime = new Date('2026-04-26T10:00:00.000Z').getTime()

const ownerActor: ActorProfile = {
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

const ownStatus: StatusNote = {
  id: 'https://activities.local/users/llun/statuses/post-1',
  actorId: 'https://activities.local/users/llun',
  actor: ownerActor,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://activities.local/@llun/post-1',
  text: 'My own post',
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

const remoteActor: ActorProfile = {
  ...ownerActor,
  id: 'https://remote.example/users/jasmine',
  username: 'jasmine',
  domain: 'remote.example',
  name: 'Jasmine'
}

const otherStatus: StatusNote = {
  ...ownStatus,
  id: 'https://remote.example/users/jasmine/statuses/post-9',
  actorId: 'https://remote.example/users/jasmine',
  actor: remoteActor,
  isLocalActor: false,
  url: 'https://remote.example/@jasmine/post-9',
  text: 'Someone else post'
}

const relationship = (
  overrides: Partial<MastodonRelationship> = {}
): MastodonRelationship => ({
  id: 'https://remote.example/users/jasmine',
  following: false,
  showing_reblogs: false,
  notifying: false,
  languages: null,
  followed_by: false,
  blocking: false,
  blocked_by: false,
  muting: false,
  muting_notifications: false,
  muting_expires_at: null,
  requested: false,
  requested_by: false,
  domain_blocking: false,
  endorsed: false,
  note: '',
  ...overrides
})

// Radix opens its menu via pointer events that jsdom can't lay out; drive it
// from the keyboard the way SectionNavDropdown's tests do.
const openMenu = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), {
    key: 'ArrowDown'
  })
  return screen.findByRole('menu')
}

const openSubmenu = async (name: string) => {
  const menu = await openMenu()
  fireEvent.keyDown(within(menu).getByRole('menuitem', { name }), {
    key: 'ArrowRight'
  })
  return waitFor(() => {
    const menus = screen.getAllByRole('menu')
    const submenu = menus[menus.length - 1]
    expect(submenu).not.toBe(menu)
    return submenu
  })
}

// Picks `choice` twice: the first save fails, the second goes through.
const expectKeptListsDropped = async (
  status: StatusNote,
  submenuName: string,
  choice: string
) => {
  forgetListPlaces()
  saveListPlace('entry', 'list', {
    viewerId: null,
    feeds: {},
    state: null,
    scroll: { scrollY: 0, anchors: [] }
  })
  render(<PostMenu status={status} isOwner canEdit={false} />)
  for (const isKept of [true, false]) {
    const submenu = await openSubmenu(submenuName)
    await act(async () => {
      fireEvent.click(within(submenu).getByRole('menuitem', { name: choice }))
    })
    await waitFor(() =>
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    )
    expect(readListPlace('entry', 'list', null) !== null).toBe(isKept)
  }
}

// Radix measures a radio's hidden form input with a ResizeObserver, which jsdom
// lacks; the report dialog's radios now sit inside a real <form>.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})

describe('PostMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(getRelationship as jest.Mock).mockResolvedValue(null)
    ;(getStatusById as jest.Mock).mockResolvedValue(null)
    ;(pinStatus as jest.Mock).mockResolvedValue({ ok: true, status: 200 })
    ;(unpinStatus as jest.Mock).mockResolvedValue({ ok: true, status: 200 })
  })

  it('shows authoring actions for the post owner', async () => {
    render(
      <PostMenu
        status={ownStatus}
        isOwner
        canEdit
        onEdit={vi.fn()}
        onPostDeleted={vi.fn()}
      />
    )

    const menu = await openMenu()
    expect(
      within(menu).getByRole('menuitem', { name: 'Edit post' })
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Change visibility' })
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Change who can quote' })
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Copy link to post' })
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Delete post' })
    ).toBeInTheDocument()
    expect(
      within(menu).queryByRole('menuitem', { name: /Report post/ })
    ).not.toBeInTheDocument()
  })

  it('offers a Quote action when onQuote is provided and fires it', async () => {
    const onQuote = vi.fn()
    render(
      <PostMenu
        status={otherStatus}
        isOwner={false}
        canEdit={false}
        onQuote={onQuote}
      />
    )

    const menu = await openMenu()
    const quoteItem = within(menu).getByRole('menuitem', { name: 'Quote post' })
    fireEvent.click(quoteItem)
    expect(onQuote).toHaveBeenCalledWith(otherStatus)
  })

  it('omits the Quote action when onQuote is not provided', async () => {
    render(<PostMenu status={otherStatus} isOwner={false} canEdit={false} />)
    const menu = await openMenu()
    expect(
      within(menu).queryByRole('menuitem', { name: 'Quote post' })
    ).not.toBeInTheDocument()
  })

  it('shows relationship actions for another actor’s post', async () => {
    render(<PostMenu status={otherStatus} isOwner={false} canEdit={false} />)

    const menu = await openMenu()
    expect(
      within(menu).getByRole('menuitem', { name: /Mention @jasmine/ })
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Mute Jasmine' })
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Block Jasmine' })
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Open original' })
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Report post' })
    ).toBeInTheDocument()
    expect(
      within(menu).queryByRole('menuitem', { name: 'Delete post' })
    ).not.toBeInTheDocument()
  })

  it('reflects an existing mute relationship with an Unmute action', async () => {
    ;(getRelationship as jest.Mock).mockResolvedValue(
      relationship({ muting: true })
    )

    render(<PostMenu status={otherStatus} isOwner={false} canEdit={false} />)

    await openMenu()
    await waitFor(() =>
      expect(
        screen.getByRole('menuitem', { name: 'Unmute Jasmine' })
      ).toBeInTheDocument()
    )
    expect(getRelationship).toHaveBeenCalledWith({
      targetActorId: otherStatus.actorId
    })
  })

  it('confirms before deleting and reports success to onPostDeleted', async () => {
    ;(deleteStatus as jest.Mock).mockResolvedValue(true)
    const onPostDeleted = vi.fn()

    render(
      <PostMenu
        status={ownStatus}
        isOwner
        canEdit
        onEdit={vi.fn()}
        onPostDeleted={onPostDeleted}
      />
    )

    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete post' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Delete this post?')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

    await waitFor(() =>
      expect(deleteStatus).toHaveBeenCalledWith({ statusId: ownStatus.id })
    )
    await waitFor(() => expect(onPostDeleted).toHaveBeenCalledWith(ownStatus))
  })

  it('submits a report with the chosen category', async () => {
    ;(createReport as jest.Mock).mockResolvedValue(true)

    render(<PostMenu status={otherStatus} isOwner={false} canEdit={false} />)

    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Report post' }))

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Submit report' })
    )

    await waitFor(() =>
      expect(createReport).toHaveBeenCalledWith(
        expect.objectContaining({
          targetActorId: otherStatus.actorId,
          statusId: otherStatus.id,
          category: 'spam'
        })
      )
    )
  })

  it('confirms a sent report and offers a copy to a remote server', async () => {
    ;(createReport as jest.Mock).mockResolvedValue(true)

    render(<PostMenu status={otherStatus} isOwner={false} canEdit={false} />)

    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Report post' }))

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(
      within(dialog).getByRole('checkbox', {
        name: 'Also send a copy to remote.example'
      })
    )
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Submit report' })
    )

    expect(
      await within(dialog).findByRole('heading', { name: 'Report sent' })
    ).toBeInTheDocument()
    expect(createReport).toHaveBeenCalledWith(
      expect.objectContaining({ forward: true })
    )
  })

  it('opens a mute confirmation that calls the mute client', async () => {
    ;(mute as jest.Mock).mockResolvedValue(relationship({ muting: true }))

    render(<PostMenu status={otherStatus} isOwner={false} canEdit={false} />)

    const menu = await openMenu()
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: 'Mute Jasmine' })
    )

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mute' }))

    await waitFor(() =>
      expect(mute).toHaveBeenCalledWith(
        expect.objectContaining({ targetActorId: otherStatus.actorId })
      )
    )
  })

  it('retries the relationship fetch on a later open when the first fetch fails', async () => {
    ;(getRelationship as jest.Mock).mockRejectedValueOnce(new Error('network'))

    render(<PostMenu status={otherStatus} isOwner={false} canEdit={false} />)

    const menu = await openMenu()
    await waitFor(() => expect(getRelationship).toHaveBeenCalledTimes(1))

    // Close (Escape on the open menu — the trigger is aria-hidden while the menu
    // is open), then reopen. A failed first fetch must not be cached, so it runs
    // again rather than leaving the menu stuck on the default Mute/Block state.
    fireEvent.keyDown(menu, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    )
    ;(getRelationship as jest.Mock).mockResolvedValue(
      relationship({ muting: true })
    )
    await openMenu()

    await waitFor(() => expect(getRelationship).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(
        screen.getByRole('menuitem', { name: 'Unmute Jasmine' })
      ).toBeInTheDocument()
    )
  })

  // Two shapes of extra item: an action the row could not fit (bookmark,
  // react), and a submenu a surface adds for something only it knows about the
  // post — the fitness activity detail's "Change gear".
  describe('extra items', () => {
    const gearSubmenu = (
      overrides: Partial<PostMenuExtraSubmenuItem> = {}
    ): PostMenuExtraSubmenuItem => ({
      key: 'change-gear',
      icon: <span data-testid="gear-icon" />,
      label: 'Change gear',
      items: [
        {
          key: 'gear-bike',
          label: 'Moots',
          checked: true,
          trailing: '42.6 km',
          onSelect: vi.fn()
        },
        {
          key: 'gear-other-bike',
          label: 'Winter bike',
          checked: false,
          onSelect: vi.fn()
        },
        {
          key: 'no-gear',
          label: 'No gear',
          checked: false,
          muted: true,
          onSelect: vi.fn()
        }
      ],
      ...overrides
    })

    it('renders a flat extra item above the menu’s own items', async () => {
      const onSelect = vi.fn()
      render(
        <PostMenu
          status={ownStatus}
          isOwner
          canEdit
          extraItems={[
            {
              key: 'bookmark',
              icon: <span />,
              label: 'Bookmark',
              onSelect
            }
          ]}
        />
      )

      const menu = await openMenu()
      const items = within(menu).getAllByRole('menuitem')
      expect(items[0]).toHaveTextContent('Bookmark')
      fireEvent.click(items[0])
      expect(onSelect).toHaveBeenCalled()
    })

    it('renders a submenu extra item as a submenu of choices', async () => {
      render(
        <PostMenu
          status={ownStatus}
          isOwner
          canEdit
          extraItems={[gearSubmenu()]}
        />
      )

      const submenu = await openSubmenu('Change gear')
      // Pick-one-of-N, so the rows carry radio semantics — the check mark is
      // decorative, so `aria-checked` is the only thing announcing the choice.
      expect(
        within(submenu).getByRole('menuitemradio', { name: /Moots/ })
      ).toHaveAttribute('aria-checked', 'true')
      expect(
        within(submenu).getByRole('menuitemradio', { name: /Winter bike/ })
      ).toHaveAttribute('aria-checked', 'false')
      // The trailing value rides along with the label rather than taking a
      // column, which is what tells two similar entries apart at a glance.
      expect(
        within(submenu).getByRole('menuitemradio', { name: /Moots/ })
      ).toHaveTextContent('Moots42.6 km')
    })

    it('fires the chosen row’s handler', async () => {
      const item = gearSubmenu()
      render(
        <PostMenu status={ownStatus} isOwner canEdit extraItems={[item]} />
      )

      const submenu = await openSubmenu('Change gear')
      fireEvent.click(
        within(submenu).getByRole('menuitemradio', { name: /Winter bike/ })
      )
      expect(item.items[1].onSelect).toHaveBeenCalled()
      expect(item.items[0].onSelect).not.toHaveBeenCalled()
    })

    it('leaves a disabled submenu unopenable rather than opening a dead one', async () => {
      render(
        <PostMenu
          status={ownStatus}
          isOwner
          canEdit
          extraItems={[
            gearSubmenu({
              disabled: true,
              items: gearSubmenu().items.map((subItem) => ({
                ...subItem,
                disabled: true
              }))
            })
          ]}
        />
      )

      const menu = await openMenu()
      const trigger = within(menu).getByRole('menuitem', {
        name: 'Change gear'
      })
      expect(trigger).toHaveAttribute('data-disabled')
      fireEvent.keyDown(trigger, { key: 'ArrowRight' })
      // A menu of choices none of which respond is worse than one that will
      // not open, so the trigger is disabled alongside its rows.
      expect(screen.getAllByRole('menu')).toHaveLength(1)
      // …and it has to LOOK disabled. Radix emits `data-disabled` on the inert
      // trigger but ships no styling for it, so without these classes it paints
      // identically to the enabled "Change visibility" beside it and reads as a
      // broken control. `DropdownMenuSubTrigger` was the one item primitive
      // missing them; its three siblings have always carried them. One
      // assertion each, because `.toHaveClass(a, b)` passes when EITHER is
      // present.
      expect(trigger).toHaveClass('data-[disabled]:opacity-50')
      expect(trigger).toHaveClass('data-[disabled]:pointer-events-none')
    })

    it('keeps the menu’s own items below the extras', async () => {
      render(
        <PostMenu
          status={ownStatus}
          isOwner
          canEdit
          onEdit={vi.fn()}
          extraItems={[gearSubmenu()]}
        />
      )

      const menu = await openMenu()
      const labels = within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
      // An extra item can only ADD — Edit, visibility and the rest are all
      // still there, and still after it.
      expect(labels[0]).toBe('Change gear')
      expect(labels).toContain('Edit post')
      expect(labels).toContain('Change visibility')
      expect(labels).toContain('Delete post')
    })

    it('does not run a disabled extra item', async () => {
      const onSelect = vi.fn()
      render(
        <PostMenu
          status={ownStatus}
          isOwner
          canEdit={false}
          extraItems={[
            {
              key: 'react',
              icon: <span />,
              label: 'React',
              disabled: true,
              onSelect
            }
          ]}
        />
      )

      const menu = await openMenu()
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'React' }))

      expect(onSelect).not.toHaveBeenCalled()
    })

    it('runs a deferUntilClosed item only after the menu has closed', async () => {
      // Radix would call onSelect straight from the click without the
      // deferral, so record whether the menu was still mounted at call time.
      let menuOpenAtSelect: boolean | undefined
      const onSelect = vi.fn(() => {
        menuOpenAtSelect = screen.queryByRole('menu') !== null
      })
      render(
        <PostMenu
          status={ownStatus}
          isOwner
          canEdit={false}
          extraItems={[
            {
              key: 'react',
              icon: <span />,
              label: 'React',
              deferUntilClosed: true,
              onSelect
            }
          ]}
        />
      )

      const menu = await openMenu()
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'React' }))

      await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1))
      expect(menuOpenAtSelect).toBe(false)
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })
  })

  describe('manual translation', () => {
    it('shows "Translate…" in the menu for same-language posts when alternate targets exist', async () => {
      render(
        <TranslationProvider statusId={ownStatus.id} language="en">
          <PostMenu status={ownStatus} isOwner={false} canEdit={false} />
        </TranslationProvider>
      )

      const menu = await openMenu()
      expect(
        await within(menu).findByRole('menuitem', { name: /Translate…/ })
      ).toBeInTheDocument()
    })

    it('invokes translation request when "Translate…" is clicked', async () => {
      const mockTranslate = vi.fn().mockResolvedValue({
        content: '<p>Translated</p>',
        spoiler_text: '',
        language: 'de',
        media_attachments: [],
        poll: null,
        detected_source_language: 'en',
        provider: 'DeepL.com'
      })
      ;(translateStatus as jest.Mock).mockImplementation(mockTranslate)

      render(
        <TranslationProvider statusId={ownStatus.id} language="en">
          <PostMenu status={ownStatus} isOwner={false} canEdit={false} />
        </TranslationProvider>
      )

      const menu = await openMenu()
      const translateItem = await within(menu).findByRole('menuitem', {
        name: /Translate…/
      })
      fireEvent.click(translateItem)

      await waitFor(() => {
        expect(mockTranslate).toHaveBeenCalledWith({
          statusId: ownStatus.id,
          language: 'de'
        })
      })
    })

    it('does not show "Translate…" when there are no alternate targets', async () => {
      ;(getTranslationLanguages as jest.Mock).mockResolvedValueOnce({})
      render(
        <TranslationProvider statusId={ownStatus.id} language="en">
          <PostMenu status={ownStatus} isOwner={false} canEdit={false} />
        </TranslationProvider>
      )

      const menu = await openMenu()
      expect(
        within(menu).queryByRole('menuitem', { name: /Translate…/ })
      ).not.toBeInTheDocument()
    })
  })

  describe('actions', () => {
    const publicOwnStatus: StatusNote = {
      ...ownStatus,
      to: [ACTIVITY_STREAM_PUBLIC]
    }

    const setClipboard = (value: Partial<Clipboard> | undefined) => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value
      })
    }

    afterEach(() => {
      cleanup()
      vi.useRealTimers()
      setClipboard(undefined)
    })

    it('hands the post to onEdit when Edit post is chosen', async () => {
      const onEdit = vi.fn()
      render(<PostMenu status={ownStatus} isOwner canEdit onEdit={onEdit} />)

      const menu = await openMenu()
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit post' }))

      expect(onEdit).toHaveBeenCalledWith(ownStatus)
    })

    it('omits Edit post when the owner cannot edit', async () => {
      render(<PostMenu status={ownStatus} isOwner canEdit={false} />)

      const menu = await openMenu()

      expect(
        within(menu).queryByRole('menuitem', { name: 'Edit post' })
      ).not.toBeInTheDocument()
    })

    it('hands the post to onReply when Mention is chosen', async () => {
      const onReply = vi.fn()
      render(
        <PostMenu
          status={otherStatus}
          isOwner={false}
          canEdit={false}
          onReply={onReply}
        />
      )

      const menu = await openMenu()
      fireEvent.click(
        within(menu).getByRole('menuitem', { name: /Mention @jasmine/ })
      )

      expect(onReply).toHaveBeenCalledWith(otherStatus)
    })

    it('does not fetch a relationship for the owner’s own post', async () => {
      render(<PostMenu status={ownStatus} isOwner canEdit={false} />)

      await openMenu()

      expect(getRelationship).not.toHaveBeenCalled()
    })

    it('links to the original for a remote post', async () => {
      render(<PostMenu status={otherStatus} isOwner={false} canEdit={false} />)

      const menu = await openMenu()
      const link = within(menu).getByRole('menuitem', { name: 'Open original' })
      expect(link).toHaveAttribute('href', otherStatus.url)
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
    })

    it('does not link to the original for a local post', async () => {
      render(<PostMenu status={ownStatus} isOwner canEdit={false} />)

      const menu = await openMenu()
      expect(
        within(menu).queryByRole('menuitem', { name: 'Open original' })
      ).not.toBeInTheDocument()
    })

    describe('pin and unpin', () => {
      it('shows Pin to profile for own public posts', async () => {
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const menu = await openMenu()
        expect(
          within(menu).getByRole('menuitem', { name: 'Pin to profile' })
        ).toBeInTheDocument()
      })

      it('lazily fetches pinned status via getStatusById when menu opens', async () => {
        ;(getStatusById as jest.Mock).mockResolvedValue({
          id: publicOwnStatus.id,
          pinned: true
        })

        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const menu = await openMenu()
        expect(getStatusById).toHaveBeenCalledWith(publicOwnStatus.id)
        expect(
          await within(menu).findByRole('menuitem', {
            name: 'Unpin from profile'
          })
        ).toBeInTheDocument()
      })

      it('does not show Pin to profile for direct posts', async () => {
        const directStatus: StatusNote = {
          ...ownStatus,
          to: ['https://activities.local/users/someone'],
          cc: []
        }
        render(<PostMenu status={directStatus} isOwner canEdit={false} />)

        const menu = await openMenu()
        expect(
          within(menu).queryByRole('menuitem', { name: /Pin/ })
        ).not.toBeInTheDocument()
      })

      it('offers Unpin for a post shown as pinned, even a direct one', async () => {
        // The API omits `pinned` on a direct post, so the read cannot tell;
        // the profile's pinned list says so instead.
        ;(getStatusById as jest.Mock).mockResolvedValue({ id: ownStatus.id })
        const directStatus: StatusNote = {
          ...ownStatus,
          to: ['https://activities.local/users/someone'],
          cc: []
        }
        render(
          <PostMenu status={directStatus} isOwner canEdit={false} isPinned />
        )

        const menu = await openMenu()
        const unpin = within(menu).getByRole('menuitem', {
          name: 'Unpin from profile'
        })
        expect(unpin).not.toHaveAttribute('aria-disabled', 'true')
        expect(getStatusById).not.toHaveBeenCalled()
        await act(async () => {
          fireEvent.click(unpin)
        })
        expect(unpinStatus).toHaveBeenCalledWith({ statusId: ownStatus.id })
      })

      it('does not show Pin to profile for other actors posts', async () => {
        render(
          <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
        )

        const menu = await openMenu()
        expect(
          within(menu).queryByRole('menuitem', { name: /Pin/ })
        ).not.toBeInTheDocument()
      })

      it('keeps the item disabled until the pinned state has loaded', async () => {
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const menu = await openMenu()
        // getStatusById resolves null here: the state never loads.
        expect(
          within(menu).getByRole('menuitem', { name: 'Pin to profile' })
        ).toHaveAttribute('aria-disabled', 'true')
      })

      it('toggles between Pin and Unpin on click and refreshes', async () => {
        ;(getStatusById as jest.Mock).mockResolvedValue({
          id: publicOwnStatus.id,
          pinned: false
        })
        ;(pinStatus as jest.Mock).mockResolvedValue({ ok: true, status: 200 })
        ;(unpinStatus as jest.Mock).mockResolvedValue({ ok: true, status: 200 })

        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        let menu = await openMenu()
        const pinItem = within(menu).getByRole('menuitem', {
          name: 'Pin to profile'
        })
        await waitFor(() =>
          expect(pinItem).not.toHaveAttribute('aria-disabled', 'true')
        )

        await act(async () => {
          fireEvent.click(pinItem)
        })

        expect(pinStatus).toHaveBeenCalledWith({ statusId: publicOwnStatus.id })
        expect(refresh).toHaveBeenCalled()

        // Reopen menu to verify it now offers Unpin
        menu = await openMenu()
        const unpinItem = within(menu).getByRole('menuitem', {
          name: 'Unpin from profile'
        })
        expect(unpinItem).toBeInTheDocument()

        await act(async () => {
          fireEvent.click(unpinItem)
        })

        expect(unpinStatus).toHaveBeenCalledWith({
          statusId: publicOwnStatus.id
        })
        expect(refresh).toHaveBeenCalledTimes(2)
      })

      it('surfaces error feedback when pin fails', async () => {
        ;(pinStatus as jest.Mock).mockResolvedValue({
          ok: false,
          // The pin route's answer to the limit: a bare 422.
          status: 422
        })
        ;(getStatusById as jest.Mock).mockResolvedValue({
          id: publicOwnStatus.id,
          pinned: false
        })

        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const menu = await openMenu()
        const pinItem = within(menu).getByRole('menuitem', {
          name: 'Pin to profile'
        })
        await waitFor(() =>
          expect(pinItem).not.toHaveAttribute('aria-disabled', 'true')
        )

        await act(async () => {
          fireEvent.click(pinItem)
        })

        expect(
          await screen.findByRole('alert', { hidden: true })
        ).toHaveTextContent('You can pin up to 5 posts. Unpin one first.')
        expect(refresh).not.toHaveBeenCalled()
      })
    })

    describe('visibility', () => {
      it('names each choice and describes it with the shared hint', async () => {
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const submenu = await openSubmenu('Change visibility')
        for (const [name, value] of [
          ['Public', 'public'],
          ['Unlisted', 'unlisted'],
          ['Followers', 'private'],
          ['Direct', 'direct']
        ] as const) {
          expect(
            within(submenu).getByRole('menuitem', { name })
          ).toHaveAccessibleDescription(VISIBILITY_HINTS[value])
        }
      })

      it('saves the picked visibility', async () => {
        ;(updateStatusVisibility as jest.Mock).mockResolvedValue(true)
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const submenu = await openSubmenu('Change visibility')
        await act(async () => {
          fireEvent.click(
            within(submenu).getByRole('menuitem', { name: 'Followers' })
          )
        })

        expect(updateStatusVisibility).toHaveBeenCalledWith({
          statusId: ownStatus.id,
          visibility: 'private'
        })
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      })

      it('drops the lists kept for Back once it is saved', async () => {
        ;(updateStatusVisibility as jest.Mock)
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true)
        await expectKeptListsDropped(
          publicOwnStatus,
          'Change visibility',
          'Followers'
        )
      })

      it('does not call the API when the current visibility is chosen again', async () => {
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const submenu = await openSubmenu('Change visibility')
        fireEvent.click(
          within(submenu).getByRole('menuitem', { name: 'Public' })
        )

        expect(updateStatusVisibility).not.toHaveBeenCalled()
      })

      it('shows an inline error when saving the visibility fails, then clears it after 4 seconds', async () => {
        ;(updateStatusVisibility as jest.Mock).mockResolvedValue(false)
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)
        const submenu = await openSubmenu('Change visibility')

        // Fake timers only from here, so Radix's menu opens on the real clock.
        vi.useFakeTimers()
        await act(async () => {
          fireEvent.click(
            within(submenu).getByRole('menuitem', { name: 'Direct' })
          )
        })

        expect(screen.getByRole('alert')).toHaveTextContent(
          "Couldn't change post visibility. Please try again."
        )
        expect(screen.getByRole('alert')).toHaveAttribute('data-row-overlay')

        await act(async () => {
          await vi.advanceTimersByTimeAsync(3999)
        })
        expect(screen.getByRole('alert')).toBeInTheDocument()

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1)
        })
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      })

      it('marks the saved visibility as the current choice when reopened', async () => {
        ;(updateStatusVisibility as jest.Mock).mockResolvedValue(true)
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const submenu = await openSubmenu('Change visibility')
        await act(async () => {
          fireEvent.click(
            within(submenu).getByRole('menuitem', { name: 'Unlisted' })
          )
        })
        await waitFor(() =>
          expect(screen.queryByRole('menu')).not.toBeInTheDocument()
        )

        const reopened = await openSubmenu('Change visibility')
        const unlisted = within(reopened).getByRole('menuitem', {
          name: 'Unlisted'
        })
        const publicItem = within(reopened).getByRole('menuitem', {
          name: 'Public'
        })
        // The check icon is the only marker of the current choice.
        expect(unlisted.querySelector('.lucide-check')).toBeInTheDocument()
        expect(
          publicItem.querySelector('.lucide-check')
        ).not.toBeInTheDocument()
      })
    })

    describe('who can quote', () => {
      it('saves the picked quote policy', async () => {
        ;(updateStatusInteractionPolicy as jest.Mock).mockResolvedValue({})
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const submenu = await openSubmenu('Change who can quote')
        await act(async () => {
          fireEvent.click(
            within(submenu).getByRole('menuitem', { name: 'No one' })
          )
        })

        expect(updateStatusInteractionPolicy).toHaveBeenCalledWith({
          statusId: ownStatus.id,
          quoteApprovalPolicy: 'nobody'
        })
      })

      it('drops the lists kept for Back once it is saved', async () => {
        ;(updateStatusInteractionPolicy as jest.Mock)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({})
        await expectKeptListsDropped(
          publicOwnStatus,
          'Change who can quote',
          'No one'
        )
      })

      it('shows an inline error when saving the quote policy fails', async () => {
        ;(updateStatusInteractionPolicy as jest.Mock).mockResolvedValue(null)
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const submenu = await openSubmenu('Change who can quote')
        await act(async () => {
          fireEvent.click(
            within(submenu).getByRole('menuitem', { name: 'Followers' })
          )
        })

        expect(screen.getByRole('alert')).toHaveTextContent(
          "Couldn't change who can quote this post. Please try again."
        )
      })
    })

    describe('copy link', () => {
      it('copies the post URL and confirms with "Link copied"', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined)
        setClipboard({ writeText })
        render(
          <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
        )

        const menu = await openMenu()
        await act(async () => {
          fireEvent.click(
            within(menu).getByRole('menuitem', { name: 'Copy link to post' })
          )
        })

        expect(writeText).toHaveBeenCalledWith(otherStatus.url)
        expect(
          screen.getByRole('menuitem', { name: 'Link copied' })
        ).toBeInTheDocument()
      })

      it('explains that HTTPS is required when the clipboard API is missing', async () => {
        setClipboard(undefined)
        render(
          <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
        )

        const menu = await openMenu()
        await act(async () => {
          fireEvent.click(
            within(menu).getByRole('menuitem', { name: 'Copy link to post' })
          )
        })

        expect(
          // The menu stays open after Copy, so Radix hides the rest of the page
          // from the accessibility tree.
          screen.getByRole('alert', { hidden: true })
        ).toHaveTextContent(
          'Copying links requires a secure (HTTPS) connection.'
        )
      })

      it('shows an error when the clipboard write is rejected', async () => {
        setClipboard({
          writeText: vi.fn().mockRejectedValue(new Error('denied'))
        })
        render(
          <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
        )

        const menu = await openMenu()
        await act(async () => {
          fireEvent.click(
            within(menu).getByRole('menuitem', { name: 'Copy link to post' })
          )
        })

        expect(
          // The menu stays open after Copy, so Radix hides the rest of the page
          // from the accessibility tree.
          screen.getByRole('alert', { hidden: true })
        ).toHaveTextContent("Couldn't copy the link. Please try again.")
      })
    })

    describe('embed post', () => {
      const unlistedOwnStatus: StatusNote = {
        ...ownStatus,
        to: [`${ownerActor.id}/followers`],
        cc: [ACTIVITY_STREAM_PUBLIC]
      }

      it('offers Embed post right after Copy link for a local public post', async () => {
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const menu = await openMenu()
        const names = within(menu)
          .getAllByRole('menuitem')
          .map((item) => item.textContent?.trim())
        const copyIndex = names.indexOf('Copy link to post')
        expect(copyIndex).toBeGreaterThanOrEqual(0)
        expect(names[copyIndex + 1]).toBe('Embed post')
      })

      it('offers Embed post for a local unlisted post', async () => {
        render(<PostMenu status={unlistedOwnStatus} isOwner canEdit={false} />)

        const menu = await openMenu()
        expect(
          within(menu).getByRole('menuitem', { name: 'Embed post' })
        ).toBeInTheDocument()
      })

      it.each([
        {
          description: 'a followers-only post',
          status: {
            ...ownStatus,
            to: [`${ownerActor.id}/followers`],
            cc: []
          }
        },
        {
          description: 'a direct post',
          status: {
            ...ownStatus,
            to: ['https://activities.local/users/someone'],
            cc: []
          }
        },
        {
          description: 'a remote public post',
          status: { ...otherStatus, to: [ACTIVITY_STREAM_PUBLIC] }
        },
        {
          description: 'a public post by an author who moved',
          status: {
            ...ownStatus,
            to: [ACTIVITY_STREAM_PUBLIC],
            actor: {
              ...ownerActor,
              movedTo: 'https://elsewhere.example/users/llun'
            }
          }
        }
      ])('leaves Embed post out for $description', async ({ status }) => {
        render(<PostMenu status={status} isOwner={false} canEdit={false} />)

        const menu = await openMenu()
        expect(
          within(menu).getByRole('menuitem', { name: 'Copy link to post' })
        ).toBeInTheDocument()
        expect(
          within(menu).queryByRole('menuitem', { name: 'Embed post' })
        ).not.toBeInTheDocument()
      })

      it('opens the embed dialog with the code', async () => {
        render(<PostMenu status={publicOwnStatus} isOwner canEdit={false} />)

        const menu = await openMenu()
        await act(async () => {
          fireEvent.click(
            within(menu).getByRole('menuitem', { name: 'Embed post' })
          )
        })

        const dialog = await screen.findByRole('dialog', {
          name: 'Embed this post'
        })
        const code = within(dialog).getByRole<HTMLTextAreaElement>('textbox', {
          name: 'Embed code'
        })
        expect(code.value).toContain(
          'data-embed-url="https://activities.local/embed/@llun/'
        )
      })
    })

    describe('relationship actions', () => {
      it('unmutes a muted account and refreshes the page', async () => {
        ;(getRelationship as jest.Mock).mockResolvedValue(
          relationship({ muting: true })
        )
        ;(unmute as jest.Mock).mockResolvedValue(relationship())
        render(
          <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
        )

        await openMenu()
        const item = await screen.findByRole('menuitem', {
          name: 'Unmute Jasmine'
        })
        await act(async () => {
          fireEvent.click(item)
        })

        expect(unmute).toHaveBeenCalledWith({
          targetActorId: otherStatus.actorId
        })
        expect(refresh).toHaveBeenCalledTimes(1)
      })

      it('unblocks a blocked account and refreshes the page', async () => {
        ;(getRelationship as jest.Mock).mockResolvedValue(
          relationship({ blocking: true })
        )
        ;(unblock as jest.Mock).mockResolvedValue(relationship())
        render(
          <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
        )

        await openMenu()
        const item = await screen.findByRole('menuitem', {
          name: 'Unblock Jasmine'
        })
        await act(async () => {
          fireEvent.click(item)
        })

        expect(unblock).toHaveBeenCalledWith({
          targetActorId: otherStatus.actorId
        })
        expect(refresh).toHaveBeenCalledTimes(1)
      })

      it.each([
        ['returns nothing', () => Promise.resolve(null)],
        ['throws', () => Promise.reject(new Error('network down'))]
      ])(
        'shows an inline error and does not refresh when unblocking %s',
        async (_name, impl) => {
          ;(getRelationship as jest.Mock).mockResolvedValue(
            relationship({ blocking: true })
          )
          ;(unblock as jest.Mock).mockImplementation(impl)
          render(
            <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
          )

          await openMenu()
          const item = await screen.findByRole('menuitem', {
            name: 'Unblock Jasmine'
          })
          await act(async () => {
            fireEvent.click(item)
          })

          expect(screen.getByRole('alert')).toHaveTextContent(
            'Failed to unblock account. Please try again.'
          )
          expect(refresh).not.toHaveBeenCalled()
        }
      )

      it.each([
        ['returns nothing', () => Promise.resolve(null)],
        ['throws', () => Promise.reject(new Error('network down'))]
      ])(
        'shows an inline error and does not refresh when unmuting %s',
        async (_name, impl) => {
          ;(getRelationship as jest.Mock).mockResolvedValue(
            relationship({ muting: true })
          )
          ;(unmute as jest.Mock).mockImplementation(impl)
          render(
            <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
          )

          await openMenu()
          const item = await screen.findByRole('menuitem', {
            name: 'Unmute Jasmine'
          })
          await act(async () => {
            fireEvent.click(item)
          })

          expect(screen.getByRole('alert')).toHaveTextContent(
            'Failed to unmute account. Please try again.'
          )
          expect(refresh).not.toHaveBeenCalled()
        }
      )

      it('confirms before blocking and offers Unblock afterwards', async () => {
        ;(block as jest.Mock).mockResolvedValue(
          relationship({ blocking: true })
        )
        render(
          <PostMenu status={otherStatus} isOwner={false} canEdit={false} />
        )

        const menu = await openMenu()
        fireEvent.click(
          within(menu).getByRole('menuitem', { name: 'Block Jasmine' })
        )
        const dialog = await screen.findByRole('dialog')
        expect(block).not.toHaveBeenCalled()
        await act(async () => {
          fireEvent.click(within(dialog).getByRole('button', { name: 'Block' }))
        })

        expect(block).toHaveBeenCalledWith({
          targetActorId: otherStatus.actorId
        })
        await waitFor(() =>
          expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        )
        await openMenu()
        expect(
          screen.getByRole('menuitem', { name: 'Unblock Jasmine' })
        ).toBeInTheDocument()
      })
    })

    it('does not bubble clicks inside the menu wrapper to the row', () => {
      const onRowClick = vi.fn()
      render(
        <div onClick={onRowClick}>
          <PostMenu status={ownStatus} isOwner canEdit={false} />
        </div>
      )

      fireEvent.click(screen.getByRole('button', { name: 'More actions' }))

      expect(onRowClick).not.toHaveBeenCalled()
    })
  })
})
