/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { ComponentProps } from 'react'

import { PostOptionsMenu } from './post-options-menu'

const baseProps: ComponentProps<typeof PostOptionsMenu> = {
  showFitnessFile: true,
  onChooseFitnessFile: vi.fn(),
  pollShowing: false,
  quoting: false,
  onTogglePoll: vi.fn(),
  contentWarningVisible: false,
  onToggleContentWarning: vi.fn(),
  previewShowing: false,
  onTogglePreview: vi.fn(),
  language: 'en',
  defaultLanguage: 'en',
  onLanguageChange: vi.fn(),
  sensitive: false,
  onToggleSensitive: vi.fn(),
  mediaCount: 0,
  allMediaArePhotos: true
}

const renderMenu = (props: Partial<ComponentProps<typeof PostOptionsMenu>>) =>
  render(<PostOptionsMenu {...baseProps} {...props} />)

const trigger = () => screen.getByRole('button', { name: 'Post options' })

// Radix dropdowns open from the keyboard in jsdom.
const openMenu = async () => {
  fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
  return screen.findByRole('menu')
}

describe('PostOptionsMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lists fitness file, poll, content warning, sensitive media, preview and language in order', async () => {
    renderMenu({})
    const menu = await openMenu()

    const items = Array.from(menu.querySelectorAll('[role^="menuitem"]'))
    expect(items.map((item) => item.textContent)).toEqual([
      'Fitness file',
      'Poll',
      'Content warning',
      'Sensitive mediaBlur any media until tapped',
      'Preview',
      'LanguageEnglish'
    ])
    expect(within(menu).getAllByRole('separator')).toHaveLength(2)
  })

  it('chooses a fitness file and closes the menu', async () => {
    const onChooseFitnessFile = vi.fn()
    renderMenu({ onChooseFitnessFile })
    await openMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Fitness file' }))

    expect(onChooseFitnessFile).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('disables the fitness file, poll and content warning items while posting', async () => {
    renderMenu({ disabled: true })
    const menu = await openMenu()

    expect(
      within(menu).getByRole('menuitem', { name: 'Fitness file' })
    ).toHaveAttribute('aria-disabled', 'true')
    expect(
      within(menu).getByRole('menuitemcheckbox', { name: 'Poll' })
    ).toHaveAttribute('aria-disabled', 'true')
    expect(
      within(menu).getByRole('menuitemcheckbox', { name: 'Content warning' })
    ).toHaveAttribute('aria-disabled', 'true')
    // Previewing changes nothing that is posted, so it stays available.
    expect(
      within(menu).getByRole('menuitemcheckbox', { name: 'Preview' })
    ).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('toggles the poll and closes the menu', async () => {
    const onTogglePoll = vi.fn()
    renderMenu({ onTogglePoll })
    await openMenu()

    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Poll' }))

    expect(onTogglePoll).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('shows the poll as checked while the poll is on', async () => {
    renderMenu({ pollShowing: true })
    await openMenu()

    expect(
      screen.getByRole('menuitemcheckbox', { name: 'Poll' })
    ).toHaveAttribute('aria-checked', 'true')
  })

  it('disables the poll with an explanation while quoting', async () => {
    const onTogglePoll = vi.fn()
    renderMenu({ quoting: true, onTogglePoll })
    await openMenu()

    // The name stays "Poll"; the explanation is its description.
    const poll = screen.getByRole('menuitemcheckbox', { name: 'Poll' })
    expect(poll).toHaveAttribute('aria-disabled', 'true')
    expect(poll).toHaveAccessibleDescription(
      'A quote post cannot include a poll'
    )

    fireEvent.click(poll)
    expect(onTogglePoll).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'Content warning',
      prop: 'contentWarningVisible',
      handler: 'onToggleContentWarning'
    },
    { name: 'Preview', prop: 'previewShowing', handler: 'onTogglePreview' },
    {
      name: 'Sensitive media',
      prop: 'sensitive',
      handler: 'onToggleSensitive'
    }
  ] as const)(
    'toggles $name without closing the menu and reflects its state',
    async ({ name, prop, handler }) => {
      const onToggle = vi.fn()
      const { rerender } = renderMenu({ [handler]: onToggle })
      await openMenu()

      const item = screen.getByRole('menuitemcheckbox', { name })
      expect(item).toHaveAttribute('aria-checked', 'false')

      fireEvent.click(item)

      expect(onToggle).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('menu')).toBeInTheDocument()

      rerender(
        <PostOptionsMenu
          {...baseProps}
          {...{ [handler]: onToggle, [prop]: true }}
        />
      )
      expect(screen.getByRole('menuitemcheckbox', { name })).toHaveAttribute(
        'aria-checked',
        'true'
      )
    }
  )

  it('does not nest an interactive control inside the toggle rows', async () => {
    renderMenu({ contentWarningVisible: true, previewShowing: true })
    await openMenu()

    for (const name of ['Content warning', 'Preview']) {
      const item = screen.getByRole('menuitemcheckbox', { name })
      expect(within(item).queryByRole('switch')).not.toBeInTheDocument()
      expect(within(item).queryByRole('button')).not.toBeInTheDocument()
    }
  })

  it('has no visibility row: the composer shows it as a chip beside Post', async () => {
    const menu = await (renderMenu({}), openMenu())
    expect(within(menu).queryByText(/visibility/i)).not.toBeInTheDocument()
  })

  describe('active state of the Post options button', () => {
    it('is not tinted while every option is off', () => {
      renderMenu({})
      expect(trigger()).not.toHaveAttribute('data-active')
      expect(trigger()).not.toHaveClass('bg-primary/10')
    })

    it.each([
      { prop: 'contentWarningVisible' },
      { prop: 'previewShowing' },
      { prop: 'pollShowing' },
      { prop: 'sensitive' }
    ] as const)('is tinted while $prop is on', ({ prop }) => {
      renderMenu({ [prop]: true })
      expect(trigger()).toHaveAttribute('data-active', 'true')
      expect(trigger()).toHaveClass('bg-primary/10', 'text-primary')
    })
  })

  describe('Sensitive media', () => {
    it.each([
      {
        mediaCount: 0,
        allMediaArePhotos: true,
        text: 'Blur any media until tapped'
      },
      {
        mediaCount: 1,
        allMediaArePhotos: true,
        text: 'Blur the photo until tapped'
      },
      {
        mediaCount: 2,
        allMediaArePhotos: true,
        text: 'Blur the 2 photos until tapped'
      },
      {
        mediaCount: 2,
        allMediaArePhotos: false,
        text: 'Blur the 2 attachments until tapped'
      }
    ])(
      'describes what it blurs ($mediaCount items)',
      async ({ mediaCount, allMediaArePhotos, text }) => {
        renderMenu({ mediaCount, allMediaArePhotos })
        await openMenu()
        expect(
          screen.getByRole('menuitemcheckbox', { name: 'Sensitive media' })
        ).toHaveAccessibleDescription(text)
      }
    )

    it('shows the state it is given (the Settings default until changed)', async () => {
      renderMenu({ sensitive: true })
      await openMenu()
      expect(
        screen.getByRole('menuitemcheckbox', { name: 'Sensitive media' })
      ).toHaveAttribute('aria-checked', 'true')
    })

    it('is disabled while posting', async () => {
      renderMenu({ disabled: true })
      await openMenu()
      expect(
        screen.getByRole('menuitemcheckbox', { name: 'Sensitive media' })
      ).toHaveAttribute('aria-disabled', 'true')
    })

    it('is left out when editing a Bluesky post', async () => {
      renderMenu({ blueskyOwnEdit: true, showFitnessFile: false })
      const menu = await openMenu()
      expect(
        within(menu).queryByRole('menuitemcheckbox', {
          name: 'Sensitive media'
        })
      ).not.toBeInTheDocument()
      // Bluesky takes a language edit, so that row stays.
      expect(
        within(menu).getByRole('menuitem', { name: /^Language/ })
      ).toBeInTheDocument()
    })
  })

  describe('Language', () => {
    const openLanguages = async () => {
      await openMenu()
      fireEvent.click(screen.getByRole('menuitem', { name: /^Language/ }))
      return screen.findByRole('searchbox', { name: 'Search languages' })
    }

    it('shows the post language by name', async () => {
      renderMenu({ language: 'de' })
      await openMenu()
      expect(
        screen.getByRole('menuitem', { name: 'Language: German' })
      ).toBeInTheDocument()
    })

    it('opens a searchable list in the menu, the post and default languages first', async () => {
      renderMenu({ language: 'th', defaultLanguage: 'en' })
      const search = await openLanguages()

      expect(search).toHaveFocus()
      const options = screen.getAllByRole('menuitemradio')
      expect(options).toHaveLength(183)
      expect(options[0]).toHaveTextContent('Thai')
      expect(options[0]).toHaveAttribute('aria-checked', 'true')
      expect(options[1]).toHaveTextContent('English')
      expect(options[1]).toHaveAttribute('aria-checked', 'false')
      // The menu's own rows are replaced, not stacked under the list.
      expect(
        screen.queryByRole('menuitemcheckbox', { name: 'Poll' })
      ).not.toBeInTheDocument()
    })

    it('filters by English name, own name or code', async () => {
      renderMenu({})
      const search = await openLanguages()

      fireEvent.change(search, { target: { value: 'deutsch' } })
      expect(
        screen.getAllByRole('menuitemradio').map((item) => item.textContent)
      ).toEqual(['GermanDeutsch'])

      fireEvent.change(search, { target: { value: 'ja' } })
      expect(
        screen.getByRole('menuitemradio', { name: /^Japanese/ })
      ).toBeInTheDocument()

      fireEvent.change(search, { target: { value: 'zzzz' } })
      expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent(
        'No languages match “zzzz”'
      )
    })

    it('keeps typed characters in the search field instead of jumping to an item', async () => {
      renderMenu({})
      const search = await openLanguages()

      fireEvent.keyDown(search, { key: 'g' })
      expect(search).toHaveFocus()

      // Arrow down moves into the list, arrow up from its top comes back.
      fireEvent.keyDown(search, { key: 'ArrowDown' })
      const first = screen.getAllByRole('menuitemradio')[0]
      expect(first).toHaveFocus()
      fireEvent.keyDown(first, { key: 'ArrowUp' })
      expect(search).toHaveFocus()
    })

    it('keeps focus in the search field while the pointer moves over the list', async () => {
      renderMenu({})
      const search = await openLanguages()

      const item = screen.getAllByRole('menuitemradio')[2]
      fireEvent.pointerMove(item, { pointerType: 'mouse' })
      fireEvent.pointerLeave(item, { pointerType: 'mouse' })
      expect(search).toHaveFocus()
    })

    it('sets the post language and closes the menu', async () => {
      const onLanguageChange = vi.fn()
      renderMenu({ onLanguageChange })
      const search = await openLanguages()

      fireEvent.change(search, { target: { value: 'french' } })
      fireEvent.click(screen.getByRole('menuitemradio', { name: /^French/ }))

      expect(onLanguageChange).toHaveBeenCalledWith('fr')
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })

    it('goes back to the options, and opens on them again', async () => {
      renderMenu({})
      await openLanguages()

      fireEvent.click(screen.getByRole('menuitem', { name: 'Back' }))
      expect(
        screen.getByRole('menuitemcheckbox', { name: 'Poll' })
      ).toBeInTheDocument()

      fireEvent.click(screen.getByRole('menuitem', { name: /^Language/ }))
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      await openMenu()
      expect(
        screen.getByRole('menuitemcheckbox', { name: 'Poll' })
      ).toBeInTheDocument()
    })

    it('is disabled while posting', async () => {
      renderMenu({ disabled: true })
      await openMenu()
      expect(
        screen.getByRole('menuitem', { name: /^Language/ })
      ).toHaveAttribute('aria-disabled', 'true')
    })
  })
})
