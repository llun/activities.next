/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import { VISIBILITY_HINTS } from '@/lib/utils/visibilityText'

import { VisibilitySelector } from './visibility-selector'

describe('VisibilitySelector', () => {
  it('names each choice and gives it the shared hint', async () => {
    render(
      <VisibilitySelector visibility="public" onVisibilityChange={vi.fn()} />
    )
    const trigger = screen.getByRole('button', { name: /set visibility/i })
    expect(trigger).toHaveAttribute('title', VISIBILITY_HINTS.public)

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const items = await screen.findAllByRole('menuitemradio')
    expect(items.map((item) => item.textContent)).toEqual([
      `Public${VISIBILITY_HINTS.public}`,
      `Unlisted${VISIBILITY_HINTS.unlisted}`,
      `Followers${VISIBILITY_HINTS.private}`,
      `Direct${VISIBILITY_HINTS.direct}`
    ])
  })

  it('shows the current visibility label on the trigger', () => {
    render(
      <VisibilitySelector visibility="unlisted" onVisibilityChange={vi.fn()} />
    )
    expect(
      screen.getByRole('button', {
        name: /set visibility, current: unlisted/i
      })
    ).toBeInTheDocument()
  })

  it('names no audience while the default is not known', async () => {
    render(<VisibilitySelector onVisibilityChange={vi.fn()} />)

    const trigger = screen.getByRole('button', {
      name: 'Set visibility, current: Default'
    })
    expect(trigger).toHaveAttribute(
      'title',
      'Uses the posting privacy saved in your settings'
    )
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    for (const option of await screen.findAllByRole('menuitemradio')) {
      expect(option).toHaveAttribute('aria-checked', 'false')
    }
  })

  it('does not say who can quote while that default is not known', async () => {
    const props = { onVisibilityChange: vi.fn(), onQuotePolicyChange: vi.fn() }
    const { rerender } = render(
      <VisibilitySelector {...props} visibility="public" />
    )

    const trigger = screen.getByRole('button', {
      name: 'Set visibility, current: Public, default for who can quote'
    })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const group = await screen.findByRole('group', {
      name: 'Who can quote: default'
    })
    for (const option of within(group).getAllByRole('menuitemradio')) {
      expect(option).toHaveAttribute('aria-checked', 'false')
    }

    rerender(
      <VisibilitySelector {...props} visibility="public" quotePolicy="public" />
    )
    expect(
      within(screen.getByRole('group', { name: 'Who can quote' })).getByRole(
        'menuitemradio',
        { name: 'Anyone' }
      )
    ).toHaveAttribute('aria-checked', 'true')
  })

  it('draws an outlined, select-like trigger in a form row', () => {
    const { rerender } = render(
      <VisibilitySelector visibility="private" onVisibilityChange={vi.fn()} />
    )
    const trigger = screen.getByRole('button', { name: /set visibility/i })
    expect(trigger).toHaveAttribute('data-appearance', 'chip')
    expect(trigger).toHaveAttribute('data-variant', 'ghost')

    rerender(
      <VisibilitySelector
        appearance="field"
        visibility="private"
        onVisibilityChange={vi.fn()}
      />
    )
    expect(trigger).toHaveAttribute('data-appearance', 'field')
    expect(trigger).toHaveAttribute('data-variant', 'outline')
  })

  it('invokes onVisibilityChange with the picked visibility', async () => {
    const onVisibilityChange = vi.fn()
    render(
      <VisibilitySelector
        visibility="public"
        onVisibilityChange={onVisibilityChange}
      />
    )

    // Radix dropdowns open from the keyboard in jsdom (matching the pattern
    // used by the post-menu / section-nav dropdown tests).
    fireEvent.keyDown(screen.getByRole('button', { name: /set visibility/i }), {
      key: 'ArrowDown'
    })
    const option = await screen.findByRole('menuitemradio', { name: /direct/i })
    fireEvent.click(option)

    expect(onVisibilityChange).toHaveBeenCalledWith('direct')
  })

  it('never shows the who-can-quote section', async () => {
    render(
      <VisibilitySelector visibility="public" onVisibilityChange={vi.fn()} />
    )

    fireEvent.keyDown(screen.getByRole('button', { name: /set visibility/i }), {
      key: 'ArrowDown'
    })
    await screen.findByRole('menuitemradio', { name: /^public/i })

    expect(screen.queryByText(/who can quote/i)).not.toBeInTheDocument()
  })

  it('marks the current visibility row as checked', async () => {
    render(
      <VisibilitySelector visibility="unlisted" onVisibilityChange={vi.fn()} />
    )

    fireEvent.keyDown(screen.getByRole('button', { name: /set visibility/i }), {
      key: 'ArrowDown'
    })

    expect(
      await screen.findByRole('menuitemradio', { name: /^unlisted/i })
    ).toHaveAttribute('aria-checked', 'true')
    expect(
      screen.getByRole('menuitemradio', { name: /^public/i })
    ).toHaveAttribute('aria-checked', 'false')
  })

  describe('with a quote policy (the composer chip)', () => {
    const open = async () => {
      fireEvent.keyDown(
        screen.getByRole('button', { name: /set visibility/i }),
        { key: 'ArrowDown' }
      )
      return screen.findByRole('group', { name: /who can quote/i })
    }

    it.each([
      { quotePolicy: 'public', words: null, icon: null },
      { quotePolicy: 'followers', words: 'Followers can quote', icon: 'users' },
      { quotePolicy: 'nobody', words: 'No one can quote', icon: 'ban' }
    ] as const)(
      'names a restricted quote policy on the chip ($quotePolicy)',
      ({ quotePolicy, words, icon }) => {
        render(
          <VisibilitySelector
            visibility="public"
            onVisibilityChange={vi.fn()}
            quotePolicy={quotePolicy}
            onQuotePolicyChange={vi.fn()}
          />
        )
        const chip = screen.getByRole('button', { name: /set visibility/i })
        expect(chip).toHaveTextContent('Public')
        if (!words || !icon) {
          expect(chip).not.toHaveAccessibleName(/can quote/)
          expect(
            chip.querySelector('svg.lucide-users, svg.lucide-ban')
          ).toBeNull()
          return
        }
        expect(chip).toHaveAccessibleName(
          `Set visibility, current: Public, ${words}`
        )
        expect(chip.querySelector(`svg.lucide-${icon}`)).not.toBeNull()
      }
    )

    it('marks the current quote policy as checked', async () => {
      render(
        <VisibilitySelector
          visibility="public"
          onVisibilityChange={vi.fn()}
          quotePolicy="followers"
          onQuotePolicyChange={vi.fn()}
        />
      )
      const quoteGroup = await open()
      expect(
        within(quoteGroup).getByRole('menuitemradio', { name: /^Followers$/i })
      ).toHaveAttribute('aria-checked', 'true')
    })

    it.each([
      { label: /^anyone$/i, policy: 'public' },
      { label: /^followers$/i, policy: 'followers' },
      { label: /^no one$/i, policy: 'nobody' }
    ] as const)(
      'changes who can quote to $policy',
      async ({ label, policy }) => {
        const onQuotePolicyChange = vi.fn()
        render(
          <VisibilitySelector
            visibility="public"
            onVisibilityChange={vi.fn()}
            quotePolicy={policy === 'followers' ? 'nobody' : 'followers'}
            onQuotePolicyChange={onQuotePolicyChange}
          />
        )
        const quoteGroup = await open()
        fireEvent.click(
          within(quoteGroup).getByRole('menuitemradio', { name: label })
        )
        expect(onQuotePolicyChange).toHaveBeenCalledWith(policy)
      }
    )
  })
})
