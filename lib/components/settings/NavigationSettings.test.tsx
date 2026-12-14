/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { ReactElement } from 'react'

import { NavPreferencesProvider } from '@/lib/components/layout/nav-preferences-context'
import { NavigationSettings } from '@/lib/components/settings/NavigationSettings'
import {
  dragRows,
  layOutRows,
  pressAndMove,
  release
} from '@/lib/testing/dragRows'

const mockUpdate = vi.fn()
vi.mock('@/lib/client', () => ({
  updateNavigationPreferences: (input: unknown) => mockUpdate(input)
}))

vi.mock('@/lib/components/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>
}))

const renderSettings = (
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

// The item name is the row's first truncated label, ahead of any chip.
const rowLabels = () =>
  screen
    .getAllByRole('listitem')
    .map((row) => row.querySelector('.truncate')?.textContent?.trim())

const rowFor = (label: string): HTMLElement => {
  const row = screen
    .getAllByRole('listitem')
    .find((candidate) => within(candidate).queryByText(label))
  if (!row) throw new Error(`No navigation row for ${label}`)
  return row
}

describe('NavigationSettings', () => {
  beforeEach(() => {
    mockUpdate.mockReset()
    mockUpdate.mockResolvedValue(true)
  })

  it('lists the items this account can reach, with their descriptions', () => {
    renderSettings(
      <NavigationSettings
        profileUrl="/@alice@example.com"
        fitnessUrl="/fitness"
        isAdmin
      />
    )

    expect(screen.getAllByRole('listitem')).toHaveLength(13)
    expect(
      screen.getByText('Posts from accounts you follow')
    ).toBeInTheDocument()
    expect(screen.getByText('Admin')).toBeInTheDocument()
    expect(screen.getByText('Fitness')).toBeInTheDocument()
    expect(screen.getByText('Profile')).toBeInTheDocument()
  })

  it('leaves out items this account does not have', () => {
    renderSettings(<NavigationSettings />)

    expect(screen.queryByText('Admin')).not.toBeInTheDocument()
    expect(screen.queryByText('Fitness')).not.toBeInTheDocument()
    expect(screen.queryByText('Profile')).not.toBeInTheDocument()
  })

  it('includes Profile when profileUrl is provided and allows hiding it', () => {
    renderSettings(<NavigationSettings profileUrl="/@alice@example.com" />)

    const row = rowFor('Profile')
    expect(
      within(row).getByRole('switch', { name: 'Show Profile' })
    ).toBeInTheDocument()
    expect(within(row).queryByText('Pinned')).not.toBeInTheDocument()
  })

  it('does not have an Account & security row', () => {
    renderSettings(
      <NavigationSettings
        profileUrl="/@alice@example.com"
        fitnessUrl="/fitness"
        isAdmin
      />
    )

    expect(screen.queryByText('Account & security')).not.toBeInTheDocument()
  })

  it('displays a note explaining where Account & security and Sign out are located', () => {
    renderSettings(<NavigationSettings />)

    expect(
      screen.getByText(
        'Account & security and Sign out are in the account menu at the bottom of the sidebar.'
      )
    ).toBeInTheDocument()
  })

  it('hides an item and marks the row', async () => {
    renderSettings(<NavigationSettings />)

    fireEvent.click(screen.getByRole('switch', { name: 'Show Liked posts' }))

    expect(
      within(rowFor('Liked posts')).getByText('under More')
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ navHidden: ['favorites'] })
      )
    )
  })

  it('shows a hidden item again', async () => {
    renderSettings(<NavigationSettings />, { hidden: ['favorites'] })

    fireEvent.click(screen.getByRole('switch', { name: 'Show Liked posts' }))

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ navHidden: [] })
      )
    )
  })

  // The grip takes 28px of every row. At 360px wide that would cut
  // "Notifications" short, so below 375px the row gives up its icon tile,
  // which takes more than that, and never the name.
  it('gives up the icon tile, not the name, where a row has no room for it and the grip', () => {
    renderSettings(<NavigationSettings />)

    const row = rowFor('Notifications')
    const tile = row.querySelector('span.bg-muted')
    expect(tile?.querySelector('svg')).not.toBeNull()
    expect(tile).toHaveClass('max-[374px]:hidden')
    const label = within(row).getByText('Notifications')
    expect(label).toHaveClass('truncate')
    expect(label.className).not.toContain('hidden')
    expect(
      within(row).getByRole('button', { name: /^Reorder Notifications/ })
        .className
    ).not.toContain('hidden')
  })

  // A 390px phone: the description wraps instead of cutting to two words,
  // and the reorder buttons grow to 40px under touch.
  it('wraps the description on a phone and sizes the reorder buttons for touch', () => {
    renderSettings(<NavigationSettings />)

    const row = rowFor('Notifications')
    const blurb = row.querySelector('p')
    expect(blurb).toHaveClass('text-xs', 'sm:truncate')
    expect(blurb).not.toHaveClass('truncate')
    expect(
      within(row).getByRole('button', { name: 'Move Notifications down' })
    ).toHaveClass('size-8', 'pointer-coarse:size-10')
  })

  it('pins an item that navigation cannot do without', () => {
    renderSettings(<NavigationSettings />)

    const row = rowFor('Settings')
    expect(within(row).getByText('Pinned')).toBeInTheDocument()
    expect(within(row).queryByRole('switch')).not.toBeInTheDocument()
  })

  it('puts the switch and the captions that replace it in one fixed-width cell', () => {
    renderSettings(<NavigationSettings />)

    const pinned = within(rowFor('Settings'))
      .getByText('Pinned')
      .closest('[data-slot="sidebar-item-status"]')
    const toggled = rowFor('Liked posts').querySelector(
      '[data-slot="sidebar-item-status"]'
    )
    expect(pinned).toHaveClass('w-16', 'shrink-0')
    expect(toggled).toHaveClass('w-16', 'shrink-0')
    expect(within(toggled as HTMLElement).getByRole('switch')).toBeVisible()
  })

  it('explains an item the admin turned off and takes the toggle away', () => {
    renderSettings(
      <NavigationSettings fitnessUrl="/fitness" features={{ fitness: false }} />
    )

    const row = rowFor('Fitness')
    expect(within(row).getByText('off for this server')).toBeInTheDocument()
    expect(within(row).getByText('Admin')).toBeInTheDocument()
    expect(within(row).queryByRole('switch')).not.toBeInTheDocument()
  })

  it('reorders from the keyboard', async () => {
    renderSettings(<NavigationSettings />)

    fireEvent.keyDown(
      within(rowFor('Search')).getByRole('button', { name: /Reorder Search/ }),
      { key: 'ArrowUp' }
    )

    await waitFor(() => expect(mockUpdate).toHaveBeenCalled())
    const [{ navOrder }] = mockUpdate.mock.calls[0]
    expect(navOrder.slice(0, 2)).toEqual(['search', 'timeline'])
  })

  it('moves past a hidden row rather than over it, because this list shows it', async () => {
    renderSettings(<NavigationSettings />, { hidden: ['explore'] })

    fireEvent.keyDown(
      within(rowFor('Notifications')).getByRole('button', {
        name: /Reorder Notifications/
      }),
      { key: 'ArrowDown' }
    )

    await waitFor(() => expect(mockUpdate).toHaveBeenCalled())
    const [{ navOrder }] = mockUpdate.mock.calls[0]
    // Explore is listed here — hidden or not — so Notifications swaps with
    // it, which is what dragging the same row does. (The sidebar's own menu
    // skips over hidden items instead: they are not on screen there.)
    expect(navOrder.slice(0, 5)).toEqual([
      'timeline',
      'search',
      'explore',
      'notifications',
      'messages'
    ])
  })

  it('reorders a hidden row from the keyboard', async () => {
    renderSettings(<NavigationSettings />, { hidden: ['explore'] })

    fireEvent.keyDown(
      within(rowFor('Explore')).getByRole('button', {
        name: /Reorder Explore/
      }),
      { key: 'ArrowUp' }
    )

    await waitFor(() => expect(mockUpdate).toHaveBeenCalled())
    const [{ navOrder }] = mockUpdate.mock.calls[0]
    expect(navOrder.slice(0, 4)).toEqual([
      'timeline',
      'search',
      'explore',
      'notifications'
    ])
  })

  it('says nothing moved at the end of the list', async () => {
    renderSettings(<NavigationSettings />)

    fireEvent.keyDown(
      within(rowFor('Timeline')).getByRole('button', {
        name: /Reorder Timeline/
      }),
      { key: 'ArrowUp' }
    )

    expect(await screen.findByText('Timeline is already first')).toBeVisible()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('announces where a moved row landed', async () => {
    renderSettings(<NavigationSettings profileUrl="/@alice@example.com" />)

    fireEvent.keyDown(
      within(rowFor('Search')).getByRole('button', { name: /Reorder Search/ }),
      { key: 'ArrowUp' }
    )

    expect(
      await screen.findByText('Search moved up, position 1 of 11')
    ).toBeVisible()
  })

  it('repeats an announcement whose wording has not changed', async () => {
    renderSettings(<NavigationSettings />)

    const up = within(rowFor('Timeline')).getByRole('button', {
      name: 'Move Timeline up'
    })
    fireEvent.click(up)
    const firstAnnouncement = await screen.findByText(
      'Timeline is already first'
    )

    fireEvent.click(up)

    // Holding a move against the end of the list says the same sentence every
    // press, and a live region that does not change announces nothing — so the
    // node carrying it has to be replaced, not left in place.
    expect(firstAnnouncement).not.toBeInTheDocument()
    expect(screen.getByText('Timeline is already first')).toBeVisible()
  })

  it('announces a failed save as an alert, and nothing on a save that worked', async () => {
    mockUpdate.mockResolvedValueOnce(false)
    renderSettings(<NavigationSettings />)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('switch', { name: 'Show Liked posts' }))

    const failure = await screen.findByText('Couldn’t save your changes')
    expect(failure.closest('[role="alert"]')).not.toBeNull()
  })

  // A live region is anything a screen reader watches for changes.
  const liveRegions = () =>
    Array.from(
      document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')
    )

  it('shows the Saved tick after a save that worked, outside any live region', async () => {
    renderSettings(<NavigationSettings />)

    fireEvent.click(screen.getByRole('switch', { name: 'Show Liked posts' }))

    const section = screen.getByRole('region', { name: 'Sidebar items' })
    const tick = await within(section).findByText('Saved')
    expect(tick).toBeVisible()
    // The tick changes twice per save and a keyboard reorder saves on every
    // keystroke, so announcing it would bury each row's own announcement.
    expect(tick.closest('[role="status"], [aria-live]')).toBeNull()
    for (const region of liveRegions()) {
      expect(region).not.toHaveTextContent('Saved')
    }
  })

  it('says only the row moved after a keyboard reorder, not that it saved', async () => {
    renderSettings(<NavigationSettings profileUrl="/@alice@example.com" />)

    fireEvent.keyDown(
      within(rowFor('Search')).getByRole('button', { name: /^Reorder Search/ }),
      { key: 'ArrowUp' }
    )

    const section = screen.getByRole('region', { name: 'Sidebar items' })
    await within(section).findByText('Saved')
    const spoken = liveRegions()
      .map((region) => region.textContent?.trim())
      .filter(Boolean)
    expect(spoken).toEqual(['Search moved up, position 1 of 11'])
  })

  it('keeps the retry under the finger that pressed it while its save runs', async () => {
    mockUpdate.mockResolvedValue(false)
    renderSettings(<NavigationSettings />)
    fireEvent.click(screen.getByRole('switch', { name: 'Show Liked posts' }))

    const retry = await screen.findByRole('button', { name: 'Try again' })
    retry.focus()
    fireEvent.click(retry)
    await act(async () => {})

    // The save failed again, and it is the same button — not a replacement the
    // user has to Tab back to from the top of the document.
    expect(screen.getByRole('button', { name: 'Try again' })).toBe(retry)
    expect(document.activeElement).toBe(retry)
  })

  it('says a retry worked: the alert clears, the tick appears, and the page speaks it once', async () => {
    mockUpdate.mockResolvedValueOnce(false)
    renderSettings(<NavigationSettings />)
    fireEvent.click(screen.getByRole('switch', { name: 'Show Liked posts' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))

    // Pressing it unmounts the button, so without this the outcome of the only
    // recovery the page offers reaches a screen reader as silence.
    const confirmation = await screen.findByText('Your changes are saved')
    expect(confirmation.closest('[aria-live="polite"]')).not.toBeNull()
    const section = screen.getByRole('region', { name: 'Sidebar items' })
    expect(within(section).getByText('Saved')).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Try again' })
    ).not.toBeInTheDocument()
  })

  // The way to reorder without dragging, and without a keyboard.
  it('reorders from the row buttons, which need neither a drag nor a keyboard', async () => {
    renderSettings(<NavigationSettings />)

    fireEvent.click(
      within(rowFor('Search')).getByRole('button', { name: 'Move Search up' })
    )

    expect(rowLabels().slice(0, 2)).toEqual(['Search', 'Timeline'])
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    const [{ navOrder }] = mockUpdate.mock.calls[0]
    expect(navOrder.slice(0, 2)).toEqual(['search', 'timeline'])
  })

  it('offers no move past either end of the list', async () => {
    renderSettings(<NavigationSettings />)

    const up = within(rowFor('Timeline')).getByRole('button', {
      name: 'Move Timeline up'
    })
    expect(up).toHaveAttribute('aria-disabled', 'true')
    expect(
      within(rowFor('Settings')).getByRole('button', {
        name: 'Move Settings down'
      })
    ).toHaveAttribute('aria-disabled', 'true')

    // Marked rather than disabled: a browser blurs a disabled element, which
    // would drop a keyboard user back to the top of the document mid-reorder.
    up.focus()
    fireEvent.click(up)
    await act(async () => {})

    expect(document.activeElement).toBe(up)
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(await screen.findByText('Timeline is already first')).toBeVisible()
  })

  it('keeps focus on the button that moved a row to the end of the list', async () => {
    renderSettings(<NavigationSettings profileUrl="/@alice@example.com" />)

    // Profile sits second from last, so one press puts it last and its own
    // "Move down" becomes inert.
    const down = within(rowFor('Profile')).getByRole('button', {
      name: 'Move Profile down'
    })
    down.focus()
    fireEvent.click(down)
    await act(async () => {})

    expect(rowLabels().at(-1)).toBe('Profile')
    expect(document.activeElement).toBe(down)
  })

  describe('dragging', () => {
    let layout: ReturnType<typeof layOutRows>

    beforeEach(() => {
      layout = layOutRows()
    })

    afterEach(() => {
      layout.mockRestore()
    })

    const gripFor = (label: string) =>
      within(rowFor(label)).getByRole('button', {
        name: new RegExp(`^Reorder ${label}`)
      })

    const isLifted = (label: string) =>
      rowFor(label).getAttribute('data-drag') === 'lifted'

    it('reorders a row dragged with the mouse, and writes nothing until the drop', async () => {
      renderSettings(<NavigationSettings />)

      // Far past the top: the row stops at the first place in the list.
      pressAndMove(rowFor('Settings'), -20)
      expect(isLifted('Settings')).toBe(true)
      expect(mockUpdate).not.toHaveBeenCalled()
      expect(rowLabels().slice(0, 2)).toEqual(['Timeline', 'Search'])

      release(-20)

      expect(rowLabels().slice(0, 2)).toEqual(['Settings', 'Timeline'])
      expect(isLifted('Settings')).toBe(false)
      await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
      const [{ navOrder }] = mockUpdate.mock.calls[0]
      expect(navOrder.slice(0, 2)).toEqual(['settings', 'timeline'])
    })

    it('moves past a hidden row, because this list shows it', async () => {
      renderSettings(<NavigationSettings />, { hidden: ['explore'] })

      dragRows(rowFor('Notifications'), 1)

      await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
      const [{ navOrder }] = mockUpdate.mock.calls[0]
      expect(navOrder.slice(0, 4)).toEqual([
        'timeline',
        'search',
        'explore',
        'notifications'
      ])
    })

    it('reorders a row dragged by its grip with a finger', async () => {
      renderSettings(<NavigationSettings />)
      // A phone has the grip (which used to be hidden where a pointer cannot
      // hover) and keeps the arrows: neither they nor what holds them is
      // hidden for any width or kind of pointer, and nothing in the row keys
      // on a pointer that cannot hover.
      const row = rowFor('Search')
      const controls = [
        gripFor('Search'),
        within(row).getByRole('button', { name: 'Move Search up' }),
        within(row).getByRole('button', { name: 'Move Search down' })
      ]
      for (const control of controls) {
        for (
          let el: Element | null = control;
          el && el !== row;
          el = el.parentElement
        ) {
          expect(el.className).not.toMatch(
            /(?:^|\s)(?:\S+:)?(?:hidden|invisible)(?=\s|$)/
          )
        }
      }
      expect(row.outerHTML).not.toContain('hover:none')

      dragRows(gripFor('Search'), 1, { pointerType: 'touch' })

      expect(rowLabels().slice(0, 3)).toEqual([
        'Timeline',
        'Notifications',
        'Search'
      ])
      await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    })

    // A finger across a row has to scroll the page, so only the grip takes it.
    it('leaves a finger on the row itself alone', async () => {
      renderSettings(<NavigationSettings />)
      // `data-drag-handle` turns the browser's touch gestures off
      // (app/globals.css): on the grip, never on the row.
      expect(gripFor('Search')).toHaveAttribute('data-drag-handle')
      expect(rowFor('Search')).not.toHaveAttribute('data-drag-handle')
      expect(rowFor('Search')).toHaveAttribute('data-drag-id', 'search')

      pressAndMove(rowFor('Search'), 1, { pointerType: 'touch' })
      expect(isLifted('Search')).toBe(false)
      release(1, { pointerType: 'touch' })
      await act(async () => {})

      expect(rowLabels().slice(0, 2)).toEqual(['Timeline', 'Search'])
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('does not pick a row up by one of its controls', async () => {
      renderSettings(<NavigationSettings />)

      pressAndMove(
        within(rowFor('Search')).getByRole('button', {
          name: 'Move Search down'
        }),
        2
      )
      expect(isLifted('Search')).toBe(false)
      release(2)
      await act(async () => {})

      expect(rowLabels().slice(0, 2)).toEqual(['Timeline', 'Search'])
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('puts the row back when Escape ends the drag', async () => {
      renderSettings(<NavigationSettings />)

      pressAndMove(rowFor('Settings'), -20)
      expect(isLifted('Settings')).toBe(true)
      fireEvent.keyDown(document.body, { key: 'Escape' })
      release(-20)
      await act(async () => {})

      expect(isLifted('Settings')).toBe(false)
      expect(rowLabels().slice(0, 2)).toEqual(['Timeline', 'Search'])
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('takes back an overshoot before the drop', async () => {
      renderSettings(<NavigationSettings />)

      pressAndMove(rowFor('Timeline'), 1)
      expect(rowFor('Search').style.transform).not.toBe('')
      // Back to where it was picked up, still held.
      fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientY: 6 })
      expect(rowFor('Search').style.transform).toBe('')
      release(0.15)
      await act(async () => {})

      expect(rowLabels().slice(0, 2)).toEqual(['Timeline', 'Search'])
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('cannot pick up a row the admin turned off, by the row or its grip', async () => {
      renderSettings(
        <NavigationSettings
          fitnessUrl="/fitness"
          features={{ fitness: false }}
        />
      )
      expect(gripFor('Fitness')).toBeDisabled()
      // The handle mark turns the browser's touch gestures off. A row that
      // cannot move does not carry it, so a swipe from its grip still scrolls.
      expect(gripFor('Fitness')).not.toHaveAttribute('data-drag-handle')

      for (const target of [rowFor('Fitness'), gripFor('Fitness')]) {
        pressAndMove(target, -3)
        expect(isLifted('Fitness')).toBe(false)
        release(-3)
      }
      await act(async () => {})

      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('drags a row past one the admin turned off', async () => {
      renderSettings(
        <NavigationSettings
          fitnessUrl="/fitness"
          features={{ fitness: false }}
        />
      )
      expect(rowLabels().slice(-4)).toEqual([
        'Saved posts',
        'Custom feeds',
        'Fitness',
        'Settings'
      ])

      dragRows(rowFor('Saved posts'), 2)

      expect(rowLabels().slice(-4)).toEqual([
        'Custom feeds',
        'Fitness',
        'Saved posts',
        'Settings'
      ])
      await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    })
  })

  it('resets to the shipped navigation', async () => {
    renderSettings(<NavigationSettings />, { hidden: ['favorites'] })

    fireEvent.click(screen.getByRole('button', { name: /Reset to defaults/ }))

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith({ navOrder: [], navHidden: [] })
    )
  })

  it('offers a retry when a save fails', async () => {
    mockUpdate.mockResolvedValueOnce(false)
    renderSettings(<NavigationSettings />)

    fireEvent.click(screen.getByRole('switch', { name: 'Show Liked posts' }))

    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByText('Couldn’t save your changes')).toBeInTheDocument()

    mockUpdate.mockResolvedValue(true)
    fireEvent.click(retry)

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
  })
})
