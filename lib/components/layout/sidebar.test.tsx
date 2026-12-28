/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import {
  type AnchorHTMLAttributes,
  type ReactElement,
  type ReactNode
} from 'react'

import {
  type DraftRecord,
  resetDraftsChannelForTesting,
  resetDraftsDbForTesting,
  saveDraft,
  setDraftsIndexedDBFactory
} from '@/lib/client/drafts'
import { DraftsProvider } from '@/lib/components/drafts/DraftsProvider'
import { NavPreferencesProvider } from '@/lib/components/layout/nav-preferences-context'
import { Sidebar } from '@/lib/components/layout/sidebar'
import { NewPostContext } from '@/lib/components/new-post/NewPostContext'
import {
  dragRows,
  layOutRows,
  pressAndMove,
  release
} from '@/lib/testing/dragRows'
import { installFakeBroadcastChannel } from '@/lib/testing/fakeBroadcastChannel'

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    prefetch,
    onClick,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string
    prefetch?: boolean | 'auto' | null
    children: ReactNode
  }) => (
    <a href={href} data-prefetch={String(prefetch)} onClick={onClick} {...rest}>
      {children}
    </a>
  )
}))

const mockPathname = vi.fn(() => '/feeds')
vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname()
}))

const mockUpdateNavigationPreferences = vi.fn()
vi.mock('@/lib/client', () => ({
  updateNavigationPreferences: (input: unknown) =>
    mockUpdateNavigationPreferences(input)
}))

vi.mock('@/lib/components/actor-switcher/ActorSwitcher', () => ({
  ActorSwitcher: ({
    user,
    currentActor
  }: {
    user?: { name?: string; username?: string; handle?: string }
    currentActor?: { name?: string; username?: string }
  }) => (
    <div data-testid="actor-switcher">
      {currentActor?.name || currentActor?.username || user?.name}
    </div>
  )
}))

const renderSidebar = (
  ui: ReactElement,
  preferences: { order?: string[]; hidden?: string[] } = {}
) =>
  render(
    <NavPreferencesProvider
      initialOrder={preferences.order}
      initialHidden={preferences.hidden}
    >
      {ui}
    </NavPreferencesProvider>
  )

const lists = [
  { id: 'a', title: 'Running club' },
  { id: 'b', title: 'Fediverse devs' }
]

describe('Sidebar', () => {
  // What a grip opens, and the drag it starts, load lazily: once the sidebar
  // is idle, or at the first press of a grip. Have them here before the tests,
  // as they are for anyone a second into a page. The `sidebar.rowMenu*` test
  // files cover the time before they arrive.
  beforeAll(async () => {
    const { unmount } = renderSidebar(<Sidebar lists={[]} />)
    const grip = screen.getAllByRole('button', {
      name: /^.+ sidebar options$/
    })[0]
    fireEvent.pointerDown(grip, { pointerId: 1 })
    fireEvent.pointerUp(window, { pointerId: 1 })
    await vi.dynamicImportSettled()
    await act(async () => {})
    unmount()
  })

  beforeEach(() => {
    mockPathname.mockReturnValue('/feeds')
  })

  it('expands the Lists group into the user lists by default on a lists route', () => {
    renderSidebar(<Sidebar lists={lists} />)

    const nav = screen.getAllByRole('navigation')[0]
    expect(
      within(nav).getByRole('link', { name: 'Running club' })
    ).toHaveAttribute('href', '/feeds/a')
    expect(
      within(nav).getByRole('link', { name: 'Fediverse devs' })
    ).toHaveAttribute('href', '/feeds/b')
  })

  // The Lists index row carries a row menu and a chevron beside its link, so
  // the current-row wash sits on the whole row, not just the link.
  it('washes the whole Lists row when the index is the current page', () => {
    renderSidebar(<Sidebar lists={lists} />)

    const nav = screen.getAllByRole('navigation')[0]
    const link = within(nav).getByRole('link', { name: 'Custom feeds' })
    expect(link).toHaveAttribute('aria-current', 'page')
    expect(link.parentElement).toHaveClass(
      'bg-surface-accent',
      'shadow-[inset_2px_0_0_var(--primary)]'
    )
    expect(link).not.toHaveClass('bg-surface-accent')
  })

  it('leaves the Lists row unwashed while one of its lists is current', () => {
    mockPathname.mockReturnValue('/feeds/a')
    renderSidebar(<Sidebar lists={lists} />)

    const nav = screen.getAllByRole('navigation')[0]
    const link = within(nav).getByRole('link', { name: 'Custom feeds' })
    expect(link).not.toHaveAttribute('aria-current')
    expect(link.parentElement).not.toHaveClass('bg-surface-accent')
  })

  it('collapses and re-expands the Lists group on toggle', () => {
    renderSidebar(<Sidebar lists={lists} />)

    const nav = screen.getAllByRole('navigation')[0]
    fireEvent.click(
      within(nav).getByRole('button', { name: 'Collapse custom feeds' })
    )
    expect(
      within(nav).queryByRole('link', { name: 'Running club' })
    ).not.toBeInTheDocument()

    fireEvent.click(
      within(nav).getByRole('button', { name: 'Expand custom feeds' })
    )
    expect(
      within(nav).getByRole('link', { name: 'Running club' })
    ).toBeInTheDocument()
  })

  it('renders Lists as a plain link when the user has no lists', () => {
    mockPathname.mockReturnValue('/')
    renderSidebar(<Sidebar lists={[]} />)

    const nav = screen.getAllByRole('navigation')[0]
    expect(
      within(nav).getByRole('link', { name: 'Custom feeds' })
    ).toHaveAttribute('href', '/feeds')
    // No collapse control without lists to collapse. The customization ⋯
    // button is still there, so this asks about the chevron specifically.
    expect(
      within(nav).queryByRole('button', {
        name: /collapse lists|expand lists/i
      })
    ).not.toBeInTheDocument()
  })

  it('renders user profile link with prefetch disabled', () => {
    mockPathname.mockReturnValue('/')
    renderSidebar(
      <Sidebar
        lists={[]}
        user={{
          handle: '@alice@activities.local',
          username: 'alice',
          name: 'Alice'
        }}
      />
    )

    const profileLinks = screen
      .getAllByRole('link')
      .filter(
        (link) => link.getAttribute('href') === '/@alice@activities.local'
      )
    expect(profileLinks.length).toBeGreaterThan(0)
    for (const link of profileLinks) {
      expect(link).toHaveAttribute('data-prefetch', 'false')
    }
  })

  it('marks Profile link with aria-current="page" when on current actor profile and omits it for other actors', () => {
    const currentActor = {
      id: 'actor-1',
      username: 'alice',
      domain: 'llun.test',
      name: 'Alice'
    }

    mockPathname.mockReturnValue('/@alice@llun.test')
    const { unmount } = renderSidebar(
      <Sidebar lists={[]} currentActor={currentActor} />
    )

    const nav = screen.getAllByRole('navigation')[0]
    expect(within(nav).getByRole('link', { name: 'Profile' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    unmount()

    mockPathname.mockReturnValue('/@bob@llun.test')
    renderSidebar(<Sidebar lists={[]} currentActor={currentActor} />)

    const updatedNav = screen.getAllByRole('navigation')[0]
    expect(
      within(updatedNav).getByRole('link', { name: 'Profile' })
    ).not.toHaveAttribute('aria-current')
  })

  describe('Profile on the short /@user URL', () => {
    const currentActor = {
      id: 'actor-1',
      username: 'alice',
      domain: 'llun.test',
      name: 'Alice'
    }
    const profileAt = (pathname: string, variant?: 'drawer') => {
      mockPathname.mockReturnValue(pathname)
      renderSidebar(
        <Sidebar lists={[]} currentActor={currentActor} variant={variant} />
      )
      return within(screen.getAllByRole('navigation')[0]).getByRole('link', {
        name: 'Profile'
      })
    }

    it.each([
      ['/@alice', true],
      ['/@Alice', true],
      ['/@alice/followers', true],
      ['/@alice@llun.test', true],
      ['/@alice@llun.test/followers', true],
      ['/@alice@llun.test/following', true],
      ['/@alice@llun.test/111', false],
      ['/@alice/111', false],
      ['/@alice@llun.test/albums/abc', false],
      ['/@alice@llun.test/fitness', false],
      ['/@alice@llun.test/111/compare', false],
      ['/@alice2', false],
      ['/@alice2/followers', false],
      ['/@bob', false],
      ['/@alice@other.test', false]
    ])('%s is current: %s', (pathname, current) => {
      const profile = profileAt(pathname)
      if (current) expect(profile).toHaveAttribute('aria-current', 'page')
      else expect(profile).not.toHaveAttribute('aria-current')
    })

    it('marks Profile in the phone drawer', () => {
      expect(profileAt('/@alice', 'drawer')).toHaveAttribute(
        'aria-current',
        'page'
      )
    })

    it('keeps the long form as the href', () => {
      expect(profileAt('/@alice')).toHaveAttribute('href', '/@alice@llun.test')
    })
  })

  describe('customization', () => {
    // jsdom has no pointer layout, so the Radix trigger opens from the
    // keyboard (same approach as the settings layout test).
    const openRowMenu = (label: string) => {
      const nav = screen.getAllByRole('navigation')[0]
      fireEvent.keyDown(
        within(nav).getByRole('button', {
          name: `${label} sidebar options`
        }),
        { key: 'ArrowDown' }
      )
    }

    // The group starts collapsed unless the route is inside it, so a test that
    // wants to see a hidden row opens it first.
    const openMoreGroup = () => {
      const nav = screen.getAllByRole('navigation')[0]
      fireEvent.click(within(nav).getByRole('button', { name: /More/ }))
    }

    beforeEach(() => {
      mockPathname.mockReturnValue('/')
      mockUpdateNavigationPreferences.mockReset()
      mockUpdateNavigationPreferences.mockResolvedValue(true)
    })

    it('renders no More group until something is hidden', () => {
      renderSidebar(<Sidebar lists={[]} />)

      const nav = screen.getAllByRole('navigation')[0]
      expect(
        within(nav).queryByRole('button', { name: /^More/ })
      ).not.toBeInTheDocument()
    })

    it('hides a row into the More group and saves the choice', async () => {
      renderSidebar(<Sidebar lists={[]} />)

      openRowMenu('Liked posts')
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Hide from sidebar' })
      )

      const nav = screen.getAllByRole('navigation')[0]
      expect(
        within(nav).queryByRole('link', { name: 'Liked posts' })
      ).not.toBeInTheDocument()

      // Hiding tidies the sidebar; it doesn't put the section out of reach.
      openMoreGroup()
      expect(
        within(nav).getByRole('link', { name: 'Liked posts' })
      ).toBeInTheDocument()

      await waitFor(() =>
        expect(mockUpdateNavigationPreferences).toHaveBeenCalledWith(
          expect.objectContaining({ navHidden: ['favorites'] })
        )
      )
    })

    it('puts a hidden item back from the More group', async () => {
      renderSidebar(<Sidebar lists={[]} />)

      openRowMenu('Liked posts')
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Hide from sidebar' })
      )

      openMoreGroup()
      const nav = screen.getAllByRole('navigation')[0]
      fireEvent.click(
        within(nav).getByRole('button', {
          name: 'Show Liked posts in sidebar'
        })
      )

      expect(
        within(nav).queryByRole('button', { name: /^More/ })
      ).not.toBeInTheDocument()
      await waitFor(() =>
        expect(mockUpdateNavigationPreferences).toHaveBeenLastCalledWith(
          expect.objectContaining({ navHidden: [] })
        )
      )
    })

    it('follows a hidden item to the More group that now holds it', () => {
      renderSidebar(<Sidebar lists={[]} />)

      openRowMenu('Explore')
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Hide from sidebar' })
      )

      // Hiding takes the grip that did it out of the navigation, so the menu's own
      // restore would leave focus on a detached node — and the user on <body>,
      // tabbing from the top of the document for every item they tidy away.
      const nav = screen.getAllByRole('navigation')[0]
      expect(document.activeElement).toBe(
        within(nav).getByRole('button', { name: /^More/ })
      )
    })

    it('follows a hidden item into the More group when it is already open', () => {
      renderSidebar(<Sidebar lists={[]} />, { hidden: ['favorites'] })

      openMoreGroup()
      openRowMenu('Explore')
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Hide from sidebar' })
      )

      const nav = screen.getAllByRole('navigation')[0]
      expect(document.activeElement).toBe(
        within(nav).getByRole('link', { name: 'Explore' })
      )
    })

    it('follows a restored item to its place in the navigation', () => {
      renderSidebar(<Sidebar lists={[]} />, {
        hidden: ['favorites', 'bookmarks']
      })

      openMoreGroup()
      const nav = screen.getAllByRole('navigation')[0]
      fireEvent.click(
        within(nav).getByRole('button', {
          name: 'Show Liked posts in sidebar'
        })
      )

      // Restoring unmounts the button that did it, and a browser hands focus
      // back to the body when that happens — so without this, putting three
      // items back means tabbing down the whole sidebar three times.
      expect(document.activeElement).toBe(
        within(nav).getByRole('link', { name: 'Liked posts' })
      )
    })

    it('offers no hide option on a pinned row', () => {
      renderSidebar(<Sidebar lists={[]} />)

      openRowMenu('Settings')

      expect(
        screen.getByRole('menuitem', { name: 'Always shown' })
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('menuitem', { name: 'Hide from sidebar' })
      ).not.toBeInTheDocument()
    })

    it('moves a row up and saves the new order', async () => {
      renderSidebar(<Sidebar lists={[]} />)

      openRowMenu('Search')
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }))

      await waitFor(() =>
        expect(mockUpdateNavigationPreferences).toHaveBeenCalledWith(
          expect.objectContaining({
            navOrder: expect.arrayContaining(['search', 'timeline'])
          })
        )
      )
      const [{ navOrder }] = mockUpdateNavigationPreferences.mock.calls[0]
      expect(navOrder.slice(0, 2)).toEqual(['search', 'timeline'])
    })

    it('moves a row down past a hidden item, to the next row on screen', async () => {
      renderSidebar(<Sidebar lists={[]} />, { hidden: ['explore'] })

      openRowMenu('Notifications')
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }))

      await waitFor(() =>
        expect(mockUpdateNavigationPreferences).toHaveBeenCalledTimes(1)
      )
      const [{ navOrder }] = mockUpdateNavigationPreferences.mock.calls[0]
      // Notifications and Messages trade places; hidden Explore keeps its slot.
      expect(navOrder.slice(0, 5)).toEqual([
        'timeline',
        'search',
        'messages',
        'explore',
        'notifications'
      ])
    })

    describe('the grip', () => {
      const gripFor = (label: string) =>
        within(screen.getAllByRole('navigation')[0]).getByRole('button', {
          name: `${label} sidebar options`
        })

      const navLabels = () =>
        within(screen.getAllByRole('navigation')[0])
          .getAllByRole('link')
          .map((link) => link.textContent)

      let layout: ReturnType<typeof layOutRows>

      beforeEach(() => {
        layout = layOutRows()
      })

      afterEach(() => {
        layout.mockRestore()
      })

      // The press may be the start of a drag, so it must not open the menu
      // the way a Radix trigger otherwise does.
      it('opens the row menu on the click, not on the press', () => {
        renderSidebar(<Sidebar lists={[]} />)
        const grip = gripFor('Search')

        fireEvent.pointerDown(grip, { pointerId: 1, button: 0, clientY: 0 })
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()

        fireEvent.pointerUp(window, { pointerId: 1, clientY: 0 })
        fireEvent.click(grip)

        expect(
          screen.getByRole('menuitem', { name: 'Move up' })
        ).toBeInTheDocument()
      })

      it('moves a row dragged by its grip, and saves once on the drop', async () => {
        renderSidebar(<Sidebar lists={[]} />)

        dragRows(gripFor('Search'), 2)

        expect(navLabels().slice(0, 4)).toEqual([
          'Timeline',
          'Notifications',
          'Explore',
          'Search'
        ])
        await waitFor(() =>
          expect(mockUpdateNavigationPreferences).toHaveBeenCalledTimes(1)
        )
        const [{ navOrder }] = mockUpdateNavigationPreferences.mock.calls[0]
        expect(navOrder.slice(0, 4)).toEqual([
          'timeline',
          'notifications',
          'explore',
          'search'
        ])
      })

      it('leaves a hidden item in its slot when a row is dragged past it', async () => {
        renderSidebar(<Sidebar lists={[]} />, { hidden: ['explore'] })

        // Explore is not on screen, so one row down is past Messages.
        dragRows(gripFor('Notifications'), 1)

        await waitFor(() =>
          expect(mockUpdateNavigationPreferences).toHaveBeenCalledTimes(1)
        )
        const [{ navOrder, navHidden }] =
          mockUpdateNavigationPreferences.mock.calls[0]
        expect(navOrder.slice(0, 5)).toEqual([
          'timeline',
          'search',
          'messages',
          'explore',
          'notifications'
        ])
        expect(navHidden).toEqual(['explore'])
      })

      it('saves nothing for a row dropped where it started', async () => {
        renderSidebar(<Sidebar lists={[]} />)
        const grip = gripFor('Search')

        // Far enough to be a drag, not far enough to pass a row.
        pressAndMove(grip, 0.25)
        expect(grip).toHaveAttribute('data-drag', 'lifted')
        release(0.25)
        await act(async () => {})

        expect(grip).not.toHaveAttribute('data-drag')
        expect(mockUpdateNavigationPreferences).not.toHaveBeenCalled()
        expect(navLabels().slice(0, 3)).toEqual([
          'Timeline',
          'Search',
          'Notifications'
        ])
      })

      it('does not open the menu on the click that ends a drag', () => {
        renderSidebar(<Sidebar lists={[]} />)
        const grip = gripFor('Search')

        dragRows(grip, 2)
        fireEvent.click(gripFor('Search'))

        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      })

      it('keeps the grip of the row being dragged in view', () => {
        renderSidebar(<Sidebar lists={[]} />)
        const grip = gripFor('Search')
        expect(grip).toHaveClass('opacity-0')
        expect(grip).not.toHaveAttribute('data-drag')

        pressAndMove(grip, 2)

        // The row follows the pointer but stops at the list's edge, so hover
        // alone would let the grip fade under a pointer that went further.
        // The drag marks the grip, and the mark is what holds it in view.
        expect(grip).toHaveAttribute('data-drag', 'lifted')
        expect(grip).toHaveClass('data-[drag=lifted]:opacity-100')
        expect(grip.closest('li')).toHaveAttribute('data-drag', 'lifted')
        release(2)
      })

      // Lists is the one row whose grip sits inline, beside its chevron.
      it('moves the Lists row by its grip as well', async () => {
        renderSidebar(<Sidebar lists={lists} />)

        dragRows(gripFor('Custom feeds'), -1)

        await waitFor(() =>
          expect(mockUpdateNavigationPreferences).toHaveBeenCalledTimes(1)
        )
        const [{ navOrder }] = mockUpdateNavigationPreferences.mock.calls[0]
        expect(navOrder.slice(7, 9)).toEqual(['lists', 'bookmarks'])
      })

      // A click only ever opens the menu. One that follows the key which
      // opened it must not close it again.
      it('keeps the menu open when a click follows the key that opened it', () => {
        renderSidebar(<Sidebar lists={[]} />)
        const grip = gripFor('Search')

        fireEvent.keyDown(grip, { key: 'Enter' })
        expect(screen.getByRole('menu')).toBeInTheDocument()

        fireEvent.click(grip)
        expect(screen.getByRole('menu')).toBeInTheDocument()
      })

      // `data-drag-handle` is what turns the browser's own touch gestures off
      // there (app/globals.css), and only the grip may have it: a swipe
      // anywhere else on a row has to scroll the list.
      it('marks the grip, and nothing else in the row, as what a finger drags by', () => {
        renderSidebar(<Sidebar variant="drawer" lists={[]} />)

        const grip = gripFor('Search')
        expect(grip).toHaveAttribute('data-drag-handle')
        const row = grip.closest('li')
        expect(row).toHaveAttribute('data-drag-id', 'search')
        expect(row?.querySelectorAll('[data-drag-handle]')).toHaveLength(1)
        expect(row).not.toHaveAttribute('data-drag-handle')
      })
    })

    it('links to the sidebar settings from the row menu', () => {
      renderSidebar(<Sidebar lists={[]} />)

      openRowMenu('Search')

      const link = screen.getByRole('menuitem', { name: 'Edit sidebar' })
      expect(link).toHaveAttribute('href', '/settings/sidebar')
      expect(link).toHaveAttribute('data-prefetch', 'false')
    })

    // The rail (md–xl) has no room for per-row menus, so hidden items live in a
    // flyout off its own More button. Every control in there has to be a real
    // menu item: Radix swallows Tab inside a menu and only moves focus between
    // the items it knows about, so anything else is unreachable.
    it('offers each hidden item and its own restore control in the rail flyout', async () => {
      renderSidebar(<Sidebar lists={[]} />, { hidden: ['favorites'] })

      const rail = screen.getAllByRole('navigation')[1]
      fireEvent.keyDown(
        within(rail).getByRole('button', { name: 'More navigation' }),
        { key: 'ArrowDown' }
      )

      const items = await screen.findAllByRole('menuitem')
      expect(
        items.map((item) => item.getAttribute('aria-label') ?? item.textContent)
      ).toEqual(['Liked posts', 'Show Liked posts in sidebar'])
    })

    it('restores from the rail flyout without closing it', async () => {
      renderSidebar(<Sidebar lists={[]} />, {
        hidden: ['favorites', 'bookmarks']
      })

      const rail = screen.getAllByRole('navigation')[1]
      fireEvent.keyDown(
        within(rail).getByRole('button', { name: 'More navigation' }),
        { key: 'ArrowDown' }
      )
      fireEvent.click(
        await screen.findByRole('menuitem', {
          name: 'Show Liked posts in sidebar'
        })
      )

      // Left open so several items can be put back in one visit.
      expect(
        await screen.findByRole('menuitem', {
          name: 'Show Saved posts in sidebar'
        })
      ).toBeInTheDocument()
      await waitFor(() =>
        expect(mockUpdateNavigationPreferences).toHaveBeenLastCalledWith(
          expect.objectContaining({ navHidden: ['bookmarks'] })
        )
      )
    })

    it('follows the last item out of the rail flyout, which closes with it', async () => {
      // Focusing a rail link opens its Radix tooltip, which measures itself.
      const originalResizeObserver = global.ResizeObserver
      global.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver

      renderSidebar(<Sidebar lists={[]} />, { hidden: ['favorites'] })

      const rail = screen.getAllByRole('navigation')[1]
      fireEvent.keyDown(
        within(rail).getByRole('button', { name: 'More navigation' }),
        { key: 'ArrowDown' }
      )
      fireEvent.click(
        await screen.findByRole('menuitem', {
          name: 'Show Liked posts in sidebar'
        })
      )

      // Restoring the only hidden item takes the flyout, and the trigger it
      // hangs off, out of the rail — so focus has nowhere to return to unless
      // it follows the item to the rail button it just became.
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(rail).getByRole('link', { name: 'Liked posts' })
        )
      )

      global.ResizeObserver = originalResizeObserver
    })

    it('marks only the open list as the current page, not its section', () => {
      mockPathname.mockReturnValue('/feeds/a')
      renderSidebar(<Sidebar lists={lists} />)

      const nav = screen.getAllByRole('navigation')[0]
      const listLink = within(nav).getByRole('link', { name: 'Running club' })
      expect(listLink).toHaveAttribute('aria-current', 'page')
      expect(listLink).toHaveClass(
        'bg-surface-accent',
        'shadow-[inset_2px_0_0_var(--primary)]'
      )
      // Two links claiming the current page reads it out twice.
      expect(
        within(nav).getByRole('link', { name: 'Custom feeds' })
      ).not.toHaveAttribute('aria-current')
    })

    it('marks the current page for assistive technology', () => {
      mockPathname.mockReturnValue('/search')
      renderSidebar(<Sidebar lists={[]} />)

      const nav = screen.getAllByRole('navigation')[0]
      expect(within(nav).getByRole('link', { name: 'Search' })).toHaveAttribute(
        'aria-current',
        'page'
      )
      expect(
        within(nav).getByRole('link', { name: 'Timeline' })
      ).not.toHaveAttribute('aria-current')
    })

    // `text-primary-text`, never `text-primary`: `--primary` is the icon orange
    // and is under the AA floor as a label (globals.contrast.test.ts guards the
    // token values, not their usage).
    it('draws only the current row label in the AA-safe text token and the inset left rule', () => {
      mockPathname.mockReturnValue('/search')
      renderSidebar(<Sidebar lists={[]} />)

      const nav = screen.getAllByRole('navigation')[0]
      const active = within(nav).getByRole('link', { name: 'Search' })
      expect(active).toHaveClass(
        'rounded-none',
        'bg-surface-accent',
        'text-primary-text',
        'shadow-[inset_2px_0_0_var(--primary)]'
      )
      expect(active).not.toHaveClass('text-primary')
      expect(active).not.toHaveClass('bg-primary/10')
      expect(active).not.toHaveClass('rounded-lg')
      const inactive = within(nav).getByRole('link', { name: 'Timeline' })
      expect(inactive).not.toHaveClass('text-primary-text')
      expect(inactive).not.toHaveClass('bg-surface-accent')
      expect(inactive).not.toHaveClass('shadow-[inset_2px_0_0_var(--primary)]')

      const rail = screen.getAllByRole('navigation')[1]
      const activeRail = within(rail).getByRole('link', { name: 'Search' })
      expect(activeRail).toHaveClass(
        'bg-surface-accent',
        'shadow-[inset_2px_0_0_var(--primary)]'
      )
    })

    it('shows the current page on the collapsed More row', () => {
      mockPathname.mockReturnValue('/liked')
      renderSidebar(<Sidebar lists={[]} />, { hidden: ['favorites'] })

      const nav = screen.getAllByRole('navigation')[0]
      const more = within(nav).getByRole('button', { name: /^More/ })
      expect(more).not.toHaveClass('text-primary-text')
      fireEvent.click(more)
      expect(more).toHaveClass('text-primary-text')
    })

    it('marks the current row of the rail flyout as the current page', async () => {
      mockPathname.mockReturnValue('/liked')
      renderSidebar(<Sidebar lists={[]} />, { hidden: ['favorites'] })

      const rail = screen.getAllByRole('navigation')[1]
      fireEvent.keyDown(
        within(rail).getByRole('button', { name: 'More navigation' }),
        { key: 'ArrowDown' }
      )

      expect(
        await screen.findByRole('menuitem', { name: 'Liked posts' })
      ).toHaveAttribute('aria-current', 'page')
    })

    it('opens the More group on its own for a route inside it', () => {
      mockPathname.mockReturnValue('/liked')
      renderSidebar(<Sidebar lists={[]} />, { hidden: ['favorites'] })

      // The group opens on its own when the route is inside it.
      const nav = screen.getAllByRole('navigation')[0]
      expect(
        within(nav).getByRole('link', { name: 'Liked posts' })
      ).toBeInTheDocument()
    })

    it('toggles the More group open and closed from its button', () => {
      mockPathname.mockReturnValue('/liked')
      renderSidebar(<Sidebar lists={[]} />, { hidden: ['favorites'] })

      const nav = screen.getAllByRole('navigation')[0]
      const more = within(nav).getByRole('button', { name: /^More/ })
      // Open on its own because the route is inside the group.
      expect(more).toHaveAttribute('aria-expanded', 'true')
      fireEvent.click(more)
      expect(more).toHaveAttribute('aria-expanded', 'false')
    })

    it('cannot move the first row up or the last row down', () => {
      renderSidebar(<Sidebar lists={[]} />)

      openRowMenu('Timeline')
      expect(screen.getByRole('menuitem', { name: 'Move up' })).toHaveAttribute(
        'aria-disabled',
        'true'
      )
    })
  })

  describe('pinned account', () => {
    const user = {
      handle: '@testuser@example.com',
      name: 'Test User',
      username: 'testuser'
    }

    it('sizes both sidebars to the dynamic viewport so Safari toolbars never cover the account', () => {
      const { container } = renderSidebar(<Sidebar lists={[]} user={user} />)

      const asides = container.querySelectorAll('aside')
      expect(asides).toHaveLength(2)
      for (const aside of asides) {
        expect(aside).toHaveClass('h-dvh')
        expect(aside).not.toHaveClass('h-screen')
      }
    })

    it('keeps the account rows clear of the home indicator', () => {
      const { container } = renderSidebar(<Sidebar lists={[]} user={user} />)

      const accountRows = Array.from(
        container.querySelectorAll('[data-testid="actor-switcher"]')
      ).map((el) => el.closest('aside > div'))
      expect(accountRows).toHaveLength(2)
      for (const row of accountRows) {
        expect(row?.className).toContain('env(safe-area-inset-bottom,0px)')
      }
    })

    it('leaves the bottom inset to the drawer panel in the drawer', () => {
      const { container } = renderSidebar(
        <Sidebar variant="drawer" lists={[]} user={user} />
      )

      const row = container
        .querySelector('[data-testid="actor-switcher"]')
        ?.closest('aside > div')
      expect(row).toHaveClass('pb-4')
      expect(row?.className).not.toContain('safe-area-inset-bottom')
    })
  })

  describe('drawer variant', () => {
    it('omits the tablet rail when variant is drawer', () => {
      renderSidebar(<Sidebar variant="drawer" lists={[]} />)

      // Responsive mode renders 2 navigation landmarks (desktop + tablet rail),
      // while drawer mode renders only 1.
      expect(screen.getAllByRole('navigation')).toHaveLength(1)
    })

    it('fires onNavigate when clicking navigation links', () => {
      const onNavigate = vi.fn()
      renderSidebar(
        <Sidebar variant="drawer" lists={[]} onNavigate={onNavigate} />
      )

      fireEvent.click(screen.getByRole('link', { name: 'Timeline' }))
      expect(onNavigate).toHaveBeenCalledTimes(1)
    })

    it('closes the drawer when the row menu leads to the sidebar settings', () => {
      const onNavigate = vi.fn()
      renderSidebar(
        <Sidebar variant="drawer" lists={[]} onNavigate={onNavigate} />
      )

      fireEvent.keyDown(
        screen.getByRole('button', { name: 'Search sidebar options' }),
        { key: 'ArrowDown' }
      )
      const link = screen.getByRole('menuitem', { name: 'Edit sidebar' })
      // jsdom cannot follow a link, and says so on every attempt.
      link.addEventListener('click', (event) => event.preventDefault())
      fireEvent.click(link)

      expect(onNavigate).toHaveBeenCalledTimes(1)
    })

    it('retains the unread notification badge on the Notifications item with accessible text', () => {
      renderSidebar(<Sidebar variant="drawer" lists={[]} unreadCount={7} />)

      expect(screen.getByText('7')).toBeInTheDocument()
      expect(screen.getByText('(7 unread)')).toBeInTheDocument()
    })

    it('shows the unresolved report count on the Admin item for admins', () => {
      renderSidebar(
        <Sidebar variant="drawer" lists={[]} isAdmin openReportCount={3} />
      )

      // jsdom drops the space before the visually hidden suffix (a browser
      // keeps it), hence `\s*`.
      const link = screen.getByRole('link', {
        name: /^Admin\s*\(3 unresolved reports\)$/
      })
      expect(within(link).getByText('3')).toHaveAttribute('aria-hidden', 'true')
      // The drawer has no hover menu to step aside for.
      expect(within(link).getByText('3')).not.toHaveClass(
        'group-hover:opacity-0'
      )
    })

    it('uses the singular for one unresolved report', () => {
      renderSidebar(
        <Sidebar variant="drawer" lists={[]} isAdmin openReportCount={1} />
      )

      expect(
        screen.getByRole('link', { name: /^Admin\s*\(1 unresolved report\)$/ })
      ).toBeInTheDocument()
    })

    it('shows no Admin count at zero, and no Admin item for a non-admin', () => {
      const { unmount } = renderSidebar(
        <Sidebar variant="drawer" lists={[]} isAdmin openReportCount={0} />
      )
      const link = screen.getByRole('link', { name: 'Admin' })
      expect(within(link).queryByText('0')).not.toBeInTheDocument()
      expect(screen.queryByText(/unresolved report/)).not.toBeInTheDocument()
      unmount()

      renderSidebar(<Sidebar variant="drawer" lists={[]} openReportCount={3} />)
      expect(
        screen.queryByRole('link', { name: /Admin/ })
      ).not.toBeInTheDocument()
    })

    it('leaves the Admin count off the Notifications item and the count off other items', () => {
      renderSidebar(
        <Sidebar
          variant="drawer"
          lists={[]}
          isAdmin
          unreadCount={7}
          openReportCount={3}
        />
      )

      expect(
        screen.getByRole('link', { name: /^Notifications\s*\(7 unread\)$/ })
      ).toBeInTheDocument()
      expect(screen.getAllByText('3')).toHaveLength(1)
    })

    it('gives drawer navigation links a 44px minimum touch target', () => {
      renderSidebar(<Sidebar variant="drawer" lists={[]} />)

      expect(screen.getByRole('link', { name: 'Timeline' })).toHaveClass(
        'min-h-[44px]'
      )
    })

    it('marks Timeline item as active when pathname is / or /app', () => {
      mockPathname.mockReturnValue('/')
      const { unmount } = renderSidebar(<Sidebar lists={[]} />)
      expect(
        screen.getAllByRole('link', { name: 'Timeline' })[0]
      ).toHaveAttribute('aria-current', 'page')
      unmount()

      mockPathname.mockReturnValue('/app')
      renderSidebar(<Sidebar lists={[]} />)
      expect(
        screen.getAllByRole('link', { name: 'Timeline' })[0]
      ).toHaveAttribute('aria-current', 'page')
    })

    it('renders skeleton account footer when isLoading is true and no user is provided', () => {
      const { container } = renderSidebar(<Sidebar lists={[]} isLoading />)

      const skeletonElements = container.querySelectorAll('.skeleton')
      expect(skeletonElements.length).toBeGreaterThan(0)
    })

    it('renders user account row instead of skeleton when user is provided even if isLoading is true', () => {
      const { container } = renderSidebar(
        <Sidebar
          lists={[]}
          isLoading
          user={{
            name: 'Alice',
            username: 'alice',
            handle: '@alice@example.com'
          }}
        />
      )

      expect(screen.getAllByText('Alice')[0]).toBeInTheDocument()
      expect(container.querySelectorAll('.skeleton')).toHaveLength(0)
    })
  })

  describe('tapping the page already open', () => {
    const scrollTo = vi.fn()
    // Runs after React's root listener, so it records what the sidebar's
    // handler decided, then stops jsdom from following the href.
    let preventedBySidebar: boolean | undefined
    const stopDocumentNavigation = (event: Event) => {
      preventedBySidebar = event.defaultPrevented
      event.preventDefault()
    }
    let originalScrollTo: typeof window.scrollTo

    beforeEach(() => {
      originalScrollTo = window.scrollTo
      preventedBySidebar = undefined
      scrollTo.mockClear()
      window.scrollTo = scrollTo
    })

    afterEach(() => {
      cleanup()
      window.scrollTo = originalScrollTo
      window.history.replaceState(null, '', '/')
      document.removeEventListener('click', stopDocumentNavigation)
    })

    it('scrolls the open page back to the top instead of following the link', () => {
      mockPathname.mockReturnValue('/')
      const onNavigate = vi.fn()
      const onStay = vi.fn()
      renderSidebar(
        <Sidebar lists={[]} onNavigate={onNavigate} onStay={onStay} />
      )

      const nav = screen.getAllByRole('navigation')[0]
      const timeline = within(nav).getByRole('link', { name: 'Timeline' })
      const click = createEvent.click(timeline, { button: 0 })
      fireEvent(timeline, click)

      expect(click.defaultPrevented).toBe(true)
      // The drawer closes without treating it as a page change, and scrolls
      // once it has released the page.
      expect(onNavigate).not.toHaveBeenCalled()
      expect(onStay).toHaveBeenCalledTimes(1)
      expect(scrollTo).not.toHaveBeenCalled()
      onStay.mock.calls[0][0]()
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    })

    it('scrolls to the top when Profile is tapped on the short /@user URL', () => {
      mockPathname.mockReturnValue('/@alice')
      renderSidebar(
        <Sidebar
          lists={[]}
          currentActor={{
            id: 'actor-1',
            username: 'alice',
            domain: 'llun.test',
            name: 'Alice'
          }}
        />
      )

      const nav = screen.getAllByRole('navigation')[0]
      const profile = within(nav).getByRole('link', { name: 'Profile' })
      const click = createEvent.click(profile, { button: 0 })
      fireEvent(profile, click)

      expect(click.defaultPrevented).toBe(true)
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    })

    it('follows the Profile link on a sub-path of the own profile', () => {
      mockPathname.mockReturnValue('/@alice/followers')
      window.history.replaceState(null, '', '/@alice/followers')
      renderSidebar(
        <Sidebar
          lists={[]}
          currentActor={{
            id: 'actor-1',
            username: 'alice',
            domain: 'llun.test',
            name: 'Alice'
          }}
        />
      )

      const nav = screen.getAllByRole('navigation')[0]
      const profile = within(nav).getByRole('link', { name: 'Profile' })
      const click = createEvent.click(profile, { button: 0 })
      document.addEventListener('click', stopDocumentNavigation)
      fireEvent(profile, click)

      expect(preventedBySidebar).toBe(false)
      expect(scrollTo).not.toHaveBeenCalled()
    })

    it('scrolls straight away outside the drawer', () => {
      mockPathname.mockReturnValue('/')
      renderSidebar(<Sidebar lists={[]} />)

      const nav = screen.getAllByRole('navigation')[0]
      const timeline = within(nav).getByRole('link', { name: 'Timeline' })
      fireEvent.click(timeline, { button: 0 })

      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    })

    it.each([
      { case: 'another page', pathname: '/search', search: '', metaKey: false },
      {
        case: 'the open page with a query, which resets it',
        pathname: '/',
        search: '?type=mentions',
        metaKey: false
      },
      {
        case: 'a modified click, for a new tab',
        pathname: '/',
        search: '',
        metaKey: true
      }
    ])('follows the link for $case', ({ pathname, search, metaKey }) => {
      mockPathname.mockReturnValue(pathname)
      window.history.replaceState(null, '', `${pathname}${search}`)
      renderSidebar(<Sidebar lists={[]} />)

      const nav = screen.getAllByRole('navigation')[0]
      const timeline = within(nav).getByRole('link', { name: 'Timeline' })
      const click = createEvent.click(timeline, { button: 0, metaKey })
      document.addEventListener('click', stopDocumentNavigation)
      fireEvent(timeline, click)

      expect(preventedBySidebar).toBe(false)
      expect(scrollTo).not.toHaveBeenCalled()
    })
  })

  describe('Admin item report count', () => {
    it('shows the count in the full sidebar, stepping aside while the row is hovered', () => {
      renderSidebar(<Sidebar lists={[]} isAdmin openReportCount={3} />)

      const nav = screen.getAllByRole('navigation')[0]
      const link = within(nav).getByRole('link', {
        name: /^Admin\s*\(3 unresolved reports\)$/
      })
      const badge = within(link).getByText('3')
      expect(badge).toHaveAttribute('aria-hidden', 'true')
      expect(badge).toHaveClass('static', 'group-hover:opacity-0')
      expect(within(link).getByText('(3 unresolved reports)')).toHaveClass(
        'sr-only'
      )
    })

    it('overlays the count on the tablet rail icon and names it on the link', () => {
      renderSidebar(<Sidebar lists={[]} isAdmin openReportCount={3} />)

      const rail = screen.getAllByRole('navigation')[1]
      const link = within(rail).getByRole('link', {
        name: 'Admin (3 unresolved reports)'
      })
      expect(within(link).getByText('3')).toHaveClass(
        'absolute',
        '-top-1',
        '-right-1'
      )
    })

    it('names the rail link with the singular for one report and plainly at zero', () => {
      const { unmount } = renderSidebar(
        <Sidebar lists={[]} isAdmin openReportCount={1} />
      )
      expect(
        within(screen.getAllByRole('navigation')[1]).getByRole('link', {
          name: 'Admin (1 unresolved report)'
        })
      ).toBeInTheDocument()
      unmount()

      renderSidebar(<Sidebar lists={[]} isAdmin openReportCount={0} />)
      const link = within(screen.getAllByRole('navigation')[1]).getByRole(
        'link',
        { name: 'Admin' }
      )
      expect(link.querySelector('[data-slot], span')).toBeNull()
    })

    it('keeps the Admin count on the row when Admin is hidden under More', async () => {
      renderSidebar(<Sidebar lists={[]} isAdmin openReportCount={3} />, {
        hidden: ['admin']
      })

      const nav = screen.getAllByRole('navigation')[0]
      fireEvent.click(within(nav).getByRole('button', { name: /^More/ }))
      const link = within(nav).getByRole('link', {
        name: /^Admin\s*\(3 unresolved reports\)$/
      })
      expect(within(link).getByText('3')).toHaveAttribute('aria-hidden', 'true')

      const rail = screen.getAllByRole('navigation')[1]
      fireEvent.keyDown(
        within(rail).getByRole('button', { name: 'More navigation' }),
        { key: 'ArrowDown' }
      )
      const flyoutLink = await screen.findByRole('menuitem', {
        name: /^Admin\s*\(3 unresolved reports\)$/
      })
      expect(within(flyoutLink).getByText('3')).toBeInTheDocument()
    })
  })

  describe('tablet rail', () => {
    it('names the unread count on the Notifications rail link and badges it', () => {
      renderSidebar(<Sidebar lists={[]} unreadCount={5} />)

      const rail = screen.getAllByRole('navigation')[1]
      const link = within(rail).getByRole('link', {
        name: 'Notifications (5 unread)'
      })
      expect(within(link).getByText('5')).toHaveClass('absolute')
    })

    it('brings the current item into view on mount and on each route change', () => {
      const scrollIntoView = vi.fn()
      const original = HTMLElement.prototype.scrollIntoView
      HTMLElement.prototype.scrollIntoView = scrollIntoView
      try {
        mockPathname.mockReturnValue('/settings')
        const { rerender } = renderSidebar(<Sidebar lists={[]} />)
        const rail = screen.getAllByRole('navigation')[1]
        expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
        expect(scrollIntoView.mock.contexts.at(-1)).toBe(
          within(rail).getByRole('link', { name: 'Settings' })
        )

        mockPathname.mockReturnValue('/notifications')
        rerender(
          <NavPreferencesProvider>
            <Sidebar lists={[]} />
          </NavPreferencesProvider>
        )
        expect(scrollIntoView.mock.contexts.at(-1)).toBe(
          within(rail).getByRole('link', { name: 'Notifications' })
        )
      } finally {
        HTMLElement.prototype.scrollIntoView = original
      }
    })
  })

  describe('Drafts item', () => {
    const draft = (id: string): DraftRecord => ({
      id,
      accountId: 'account-1',
      actorId: 'actor-1',
      revision: 0,
      createdAt: 1,
      updatedAt: 1,
      composer: 'post-box',
      text: 'hello',
      contentWarning: '',
      contentWarningVisible: false,
      visibility: 'public',
      quoteApprovalPolicy: 'public',
      attachments: []
    })

    const renderWithDrafts = async (
      ui: ReactElement,
      saved: number,
      provided = true
    ) => {
      for (let i = 0; i < saved; i++) {
        await saveDraft(draft(`d${i}`), { expectedRevision: 0, epoch: 0 })
      }
      return renderSidebar(
        provided ? (
          <DraftsProvider accountId="account-1" actorId="actor-1">
            {ui}
          </DraftsProvider>
        ) : (
          ui
        )
      )
    }

    beforeEach(() => {
      installFakeBroadcastChannel()
      setDraftsIndexedDBFactory(new IDBFactory())
    })

    afterEach(() => {
      cleanup()
      resetDraftsChannelForTesting()
      setDraftsIndexedDBFactory(null)
      resetDraftsDbForTesting()
      vi.unstubAllGlobals()
    })

    it('links to /drafts after Messages, with no badge at 0', async () => {
      await renderWithDrafts(<Sidebar lists={[]} />, 0)

      const nav = screen.getAllByRole('navigation')[0]
      const names = within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent)
      expect(names.indexOf('Drafts')).toBe(names.indexOf('Messages') + 1)
      expect(within(nav).getByRole('link', { name: 'Drafts' })).toHaveAttribute(
        'href',
        '/drafts'
      )
    })

    it('shows a gray count badge with sr-only text in the full sidebar', async () => {
      await renderWithDrafts(<Sidebar lists={[]} />, 3)

      const nav = screen.getAllByRole('navigation')[0]
      const link = await within(nav).findByRole('link', {
        name: /Drafts\s*\(3 unsent\)/
      })
      const badge = within(link).getByText('3')
      expect(badge).toHaveAttribute('data-tone', 'gray')
      expect(badge).toHaveAttribute('aria-hidden', 'true')
      expect(within(link).getByText('(3 unsent)')).toHaveClass('sr-only')
    })

    it('counts the posts a check keeps back too, and says which is which', async () => {
      for (const id of ['d0', 'd1']) {
        await saveDraft(draft(id), { expectedRevision: 0, epoch: 0 })
      }
      renderSidebar(
        <DraftsProvider
          accountId="account-1"
          actorId="actor-1"
          heldPostIds={['a', 'b', 'c']}
        >
          <Sidebar lists={[]} />
        </DraftsProvider>
      )

      const [nav, rail] = screen.getAllByRole('navigation')
      const link = await within(nav).findByRole('link', {
        name: /Drafts\s*\(2 unsent, 3 being checked\)/
      })
      expect(within(link).getByText('5')).toHaveAttribute('data-tone', 'gray')
      expect(
        within(rail).getByRole('link', {
          name: 'Drafts (2 unsent, 3 being checked)'
        })
      ).toBeInTheDocument()
    })

    it('shows the badge for a post being checked with no draft saved', async () => {
      renderSidebar(
        <DraftsProvider
          accountId="account-1"
          actorId="actor-1"
          heldPostIds={['a']}
        >
          <Sidebar lists={[]} />
        </DraftsProvider>
      )

      const nav = screen.getAllByRole('navigation')[0]
      const link = await within(nav).findByRole('link', {
        name: /Drafts\s*\(1 being checked\)/
      })
      expect(within(link).getByText('1')).toBeInTheDocument()
    })

    it('shows the badge in the phone drawer', async () => {
      await renderWithDrafts(<Sidebar variant="drawer" lists={[]} />, 2)

      const link = await screen.findByRole('link', {
        name: /Drafts\s*\(2 unsent\)/
      })
      expect(within(link).getByText('2')).toHaveAttribute('data-tone', 'gray')
    })

    it('overlays the badge on the tablet rail icon and names it on the link', async () => {
      await renderWithDrafts(<Sidebar lists={[]} />, 4)

      const rail = screen.getAllByRole('navigation')[1]
      const link = await within(rail).findByRole('link', {
        name: 'Drafts (4 unsent)'
      })
      const badge = within(link).getByText('4')
      expect(badge).toHaveAttribute('data-tone', 'gray')
      expect(badge).toHaveClass('absolute', '-top-1', '-right-1')
      // A solid fill with real contrast on the light rail, not bg-muted.
      expect(badge).toHaveClass(
        'bg-muted-foreground',
        'text-background',
        'dark:bg-muted-foreground',
        'dark:text-background'
      )
      expect(badge).not.toHaveClass('bg-muted')
      expect(badge).not.toHaveClass('dark:bg-[#383838]')
    })

    it('caps the count at 99+', async () => {
      await renderWithDrafts(<Sidebar variant="drawer" lists={[]} />, 100)

      expect(await screen.findByText('99+')).toBeInTheDocument()
    })

    it('shows no badge outside a DraftsProvider', async () => {
      await renderWithDrafts(<Sidebar variant="drawer" lists={[]} />, 2, false)

      const link = screen.getByRole('link', { name: 'Drafts' })
      expect(within(link).queryByText('2')).not.toBeInTheDocument()
    })
  })
})

describe('Sidebar logo', () => {
  const homeLinks = (domainName?: string | null) => {
    render(
      <NavPreferencesProvider>
        <Sidebar domainName={domainName} />
      </NavPreferencesProvider>
    )
    // The full sidebar's, then the rail's (jsdom hides neither).
    return screen.getAllByRole('link', { name: / home$/, hidden: true })
  }

  it("shows the domain's own name, and names the rail's logo with it", () => {
    const [full, rail] = homeLinks('Field Notes of a Very Long Winter')

    expect(full).toHaveAccessibleName('Field Notes of a Very Long Winter home')
    expect(full).toHaveClass('min-w-0')
    // Cut short beside the New post keycap, which never shrinks.
    expect(
      within(full).getByText('Field Notes of a Very Long Winter')
    ).toHaveClass('truncate')
    expect(rail).toHaveAccessibleName('Field Notes of a Very Long Winter home')
    expect(rail).toHaveTextContent('')
  })

  it('says Activities where nobody named the domain', () => {
    const [full, rail] = homeLinks(null)

    expect(full).toHaveTextContent('Activities')
    expect(full).toHaveAccessibleName('Activities home')
    expect(rail).toHaveAccessibleName('Activities home')
  })
})

describe('Sidebar New post entry', () => {
  const renderWithNewPost = (variant?: 'drawer') => {
    mockPathname.mockReturnValue('/notifications')
    const openNewPost = vi.fn()
    renderSidebar(
      <NewPostContext.Provider
        value={{
          openNewPost,
          registerInlineComposer: () => () => {},
          suppressFloatingButton: () => () => {}
        }}
      >
        <Sidebar lists={[]} variant={variant} />
      </NewPostContext.Provider>
    )
    return openNewPost
  }

  it("puts a New post keycap in the full sidebar's logo row and under the rail's logo", () => {
    const openNewPost = renderWithNewPost()
    const buttons = screen.getAllByRole('button', { name: 'New post' })
    // The xl sidebar's keycap and the md rail's: both icon-only pencils.
    expect(buttons).toHaveLength(2)
    for (const button of buttons) expect(button).not.toHaveTextContent(/\S/)
    // In the xl sidebar it shares the logo's row instead of a row of its own.
    const homeLinks = screen.getAllByRole('link', { name: 'Activities home' })
    expect(
      buttons.some((button) =>
        homeLinks.some((link) => link.parentElement === button.parentElement)
      )
    ).toBe(true)
    for (const button of buttons) fireEvent.click(button)
    expect(openNewPost).toHaveBeenCalledTimes(2)
  })

  it('leaves New post out of the phone drawer', () => {
    renderWithNewPost('drawer')
    expect(
      screen.queryByRole('button', { name: 'New post' })
    ).not.toBeInTheDocument()
  })
})
