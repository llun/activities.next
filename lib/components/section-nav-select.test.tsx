/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { Activity, ListFilter, Wrench } from 'lucide-react'

import {
  SectionNavSelect,
  type SectionNavSelectTab
} from '@/lib/components/section-nav-select'

// next/link swallows `prefetch` instead of reflecting it in the DOM, so the
// mock surfaces it as a data attribute for the link rows to be checked.
vi.mock('next/link', async () => {
  const { forwardRef } = await import('react')
  return {
    default: forwardRef<
      HTMLAnchorElement,
      React.ComponentProps<'a'> & { prefetch?: boolean | 'auto' | null }
    >(({ prefetch, children, ...rest }, ref) => (
      <a ref={ref} data-prefetch={String(prefetch)} {...rest}>
        {children}
      </a>
    ))
  }
})

type View = 'components' | 'activities'

const tabs: SectionNavSelectTab<View>[] = [
  { id: 'components', label: 'Components', icon: Wrench },
  { id: 'activities', label: 'Activities', icon: Activity }
]

const renderSelect = ({
  active = 'components' as View,
  onChange = vi.fn()
} = {}) => {
  render(
    <SectionNavSelect
      label="Gear sections"
      tabs={tabs}
      active={active}
      onChange={onChange}
    />
  )
  return { onChange }
}

// Open the Radix menu via keyboard (jsdom has no pointer layout), then scope
// assertions to the open menu.
const openMenu = async () => {
  const nav = screen.getByRole('navigation', { name: 'Gear sections' })
  fireEvent.keyDown(within(nav).getByRole('button'), { key: 'ArrowDown' })
  return screen.findByRole('menu')
}

describe('SectionNavSelect', () => {
  it('labels the nav landmark and names the active tab in the trigger', () => {
    renderSelect({ active: 'activities' })

    const nav = screen.getByRole('navigation', { name: 'Gear sections' })
    expect(within(nav).getByRole('button')).toHaveTextContent('Activities')
  })

  it('falls back to the first tab when the active id matches nothing', () => {
    renderSelect({ active: 'nowhere' as View })

    const nav = screen.getByRole('navigation', { name: 'Gear sections' })
    expect(within(nav).getByRole('button')).toHaveTextContent('Components')
  })

  it('lists every tab and marks the active one current', async () => {
    renderSelect({ active: 'activities' })

    const menu = await openMenu()
    for (const label of ['Components', 'Activities']) {
      expect(within(menu).getByRole('menuitem', { name: label })).toBeVisible()
    }
    // Nothing navigates here, so the boolean form rather than "page".
    expect(
      within(menu).getByRole('menuitem', { name: 'Activities' })
    ).toHaveAttribute('aria-current', 'true')
    expect(
      within(menu).getByRole('menuitem', { name: 'Components' })
    ).not.toHaveAttribute('aria-current')
  })

  it('keeps a focus indicator on the active row, which pins its own colours', async () => {
    // The active row holds its wash on `focus:`, and the shared menu item sets
    // `outline-none`, so without the ring the focused current row is
    // pixel-identical to its resting state — a keyboard user arrowing down the
    // list watches the highlight vanish on exactly one row (WCAG 2.4.7).
    // Asserted on the class string rather than a computed style because jsdom
    // does not evaluate Tailwind, exactly as the twin's suite does.
    renderSelect({ active: 'activities' })

    const menu = await openMenu()
    const active = within(menu).getByRole('menuitem', { name: 'Activities' })
    expect(active.className).toMatch(/focus:bg-primary\/10/)
    expect(active.className).toMatch(/focus:ring-2/)
    // The shared item's `dark:focus:bg-muted` survives tailwind-merge unless
    // the row carries its own `dark:focus:` background, and would turn the
    // hovered current row grey in dark.
    expect(active.className).toMatch(/dark:focus:bg-primary\/10/)
    expect(active.className).not.toMatch(/dark:focus:bg-muted/)
    // `text-primary-text`, never `text-primary`: `--primary` is the icon
    // orange and is under the AA floor as a foreground. Nothing else in the
    // repo catches that regression on a text node.
    expect(active.className).toMatch(/text-primary-text/)

    expect(
      within(menu).getByRole('menuitem', { name: 'Components' }).className
    ).not.toMatch(/focus:ring-2/)
  })

  it('reports the chosen tab to its caller', async () => {
    const { onChange } = renderSelect({ active: 'components' })

    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Activities' }))

    expect(onChange).toHaveBeenCalledWith('activities')
  })

  describe('with link rows', () => {
    const linkTabs: SectionNavSelectTab<View>[] = [
      { ...tabs[0], href: '/@maya@example.com' },
      { ...tabs[1], href: '/@maya@example.com?view=activities' }
    ]

    it('makes each row a link that is never prefetched and marks the current page', async () => {
      render(
        <SectionNavSelect
          label="Gear sections"
          tabs={linkTabs}
          active="activities"
        />
      )

      const menu = await openMenu()
      const rows = within(menu).getAllByRole('menuitem')
      expect(rows.map((row) => row.tagName)).toEqual(['A', 'A'])
      expect(rows.map((row) => row.getAttribute('href'))).toEqual([
        '/@maya@example.com',
        '/@maya@example.com?view=activities'
      ])
      // Each row is a per-user route: opening the menu must not fetch three.
      expect(rows.map((row) => row.getAttribute('data-prefetch'))).toEqual([
        'false',
        'false'
      ])
      expect(rows[1]).toHaveAttribute('aria-current', 'page')
      expect(rows[0]).not.toHaveAttribute('aria-current')
      expect(rows[1].className).toMatch(/text-primary-text/)
    })
  })

  describe('trigger', () => {
    const trigger = () =>
      within(
        screen.getByRole('navigation', { name: 'Gear sections' })
      ).getByRole('button')

    it('shows the given icon in place of the active tab icon', () => {
      const { rerender } = render(
        <SectionNavSelect
          label="Gear sections"
          tabs={tabs}
          active="activities"
          onChange={vi.fn()}
        />
      )
      expect(trigger().querySelector('.lucide-activity')).toBeInTheDocument()

      rerender(
        <SectionNavSelect
          label="Gear sections"
          tabs={tabs}
          active="activities"
          onChange={vi.fn()}
          triggerIcon={ListFilter}
        />
      )
      expect(trigger().querySelector('.lucide-list-filter')).toBeInTheDocument()
      expect(
        trigger().querySelector('.lucide-activity')
      ).not.toBeInTheDocument()
    })

    it.each([
      { active: 'components' as View, tinted: false },
      { active: 'activities' as View, tinted: true }
    ])(
      'compact keeps the name below sm and tints only a filtered view ($active)',
      ({ active, tinted }) => {
        render(
          <SectionNavSelect
            label="Gear sections"
            tabs={tabs}
            active={active}
            onChange={vi.fn()}
            compact
          />
        )

        // The label is hidden visually, never removed: it is the button's name.
        expect(trigger()).toHaveAccessibleName(
          active === 'components' ? 'Components' : 'Activities'
        )
        expect(trigger().className).toMatch(/max-sm:size-11/)
        // An icon button below `sm`: the label is there for the name only.
        expect(
          within(trigger()).getByText(/Components|Activities/)
        ).toHaveClass('max-sm:sr-only')
        expect(/max-sm:bg-primary\/10/.test(trigger().className)).toBe(tinted)
      }
    )

    it('matches a header action row: the shared control height, and a padded icon pair when compact', () => {
      render(
        <SectionNavSelect
          label="Gear sections"
          tabs={tabs}
          active="components"
          onChange={vi.fn()}
          compact
          inActionRow
        />
      )

      // 36px, 40px under a coarse pointer, as Refresh beside it: a fixed
      // height would leave the two uneven on touch.
      expect(trigger()).toHaveClass('h-(--control-h)')
      expect(trigger().className).toMatch(/max-sm:w-14/)
      expect(trigger().className).not.toMatch(/\bh-(?:9|10)\b|max-sm:size-11/)
      // A chrome control like Refresh beside it: the hairline border in dark.
      expect(trigger()).toHaveClass('dark:border-border')
    })

    it('keeps the filtered tint over the dark chrome border in an action row', () => {
      render(
        <SectionNavSelect
          label="Gear sections"
          tabs={tabs}
          active="activities"
          onChange={vi.fn()}
          compact
          inActionRow
        />
      )

      expect(trigger()).toHaveClass(
        'max-sm:border-primary/40',
        'dark:max-sm:border-primary/40'
      )
    })

    it('is the full labelled trigger at every width unless compact', () => {
      renderSelect({ active: 'activities' })

      expect(trigger().className).not.toMatch(/max-sm:/)
      expect(trigger().innerHTML).not.toMatch(/sr-only/)
      // Outside a header it keeps the outline button's own border in dark.
      expect(trigger()).not.toHaveClass('dark:border-border')
    })
  })

  it('renders nothing when it has no tabs to offer', () => {
    const { container } = render(
      <SectionNavSelect
        label="Gear sections"
        tabs={[]}
        active={'components' as View}
        onChange={vi.fn()}
      />
    )

    expect(container).toBeEmptyDOMElement()
  })
})
