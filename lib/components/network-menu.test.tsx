/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import { NetworkMenu } from '@/lib/components/network-menu'

const HOME = [
  { id: 'all', href: '/' },
  { id: 'activitypub', href: '/?network=activitypub' },
  { id: 'bluesky', href: '/?network=bluesky' }
] as const

const trigger = () =>
  within(screen.getByRole('navigation', { name: 'Show posts from' })).getByRole(
    'button'
  )

// Radix opens on a key press in jsdom (it has no pointer layout).
const rows = async () => {
  fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
  return within(await screen.findByRole('menu')).getAllByRole('menuitem')
}

describe('NetworkMenu', () => {
  it('names the network on screen in a filter trigger', () => {
    render(
      <NetworkMenu label="Show posts from" active="bluesky" links={HOME} />
    )

    expect(trigger()).toHaveAccessibleName('Bluesky')
    expect(trigger().querySelector('.lucide-list-filter')).toBeInTheDocument()
  })

  it('links each network it is given, in order, and marks the one on screen', async () => {
    render(
      <NetworkMenu label="Show posts from" active="activitypub" links={HOME} />
    )

    const items = await rows()
    expect(
      items.map((row) => [row.textContent, row.getAttribute('href')])
    ).toEqual([
      ['All networks', '/'],
      ['Fediverse', '/?network=activitypub'],
      ['Bluesky', '/?network=bluesky']
    ])
    expect(items[1]).toHaveAttribute('aria-current', 'page')
    expect(items[0]).not.toHaveAttribute('aria-current')
  })

  it('marks the Bluesky row with the butterfly', async () => {
    render(<NetworkMenu label="Show posts from" active="all" links={HOME} />)

    expect(
      (await rows())[2].querySelector('.lucide-bluesky')
    ).toBeInTheDocument()
  })

  it('is as wide as its trigger and opens from the row end it sits at', async () => {
    render(
      <NetworkMenu
        label="Show posts from"
        active="all"
        links={HOME}
        className="ml-auto"
      />
    )

    // An icon below `sm`, 176px from there up; never the row's full width.
    expect(
      screen.getByRole('navigation', { name: 'Show posts from' })
    ).toHaveClass('w-auto', 'shrink-0', 'sm:w-44', 'ml-auto')
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    expect(await screen.findByRole('menu')).toHaveAttribute('data-align', 'end')
  })

  it('offers only the networks a list has', async () => {
    render(
      <NetworkMenu
        label="Show posts from"
        active="activitypub"
        links={[
          { id: 'activitypub', href: '/followers' },
          { id: 'bluesky', href: '/followers?network=bluesky' }
        ]}
      />
    )

    expect((await rows()).map((row) => row.textContent)).toEqual([
      'Fediverse',
      'Bluesky'
    ])
  })

  it.each([
    { active: 'all' as const, tinted: false },
    { active: 'bluesky' as const, tinted: true }
  ])(
    'is an icon button below sm, tinted only off the default view ($active)',
    ({ active, tinted }) => {
      render(
        <NetworkMenu label="Show posts from" active={active} links={HOME} />
      )

      expect(
        within(trigger()).getByText(tinted ? 'Bluesky' : 'All networks')
      ).toHaveClass('max-sm:sr-only')
      expect(/max-sm:bg-primary\/10/.test(trigger().className)).toBe(tinted)
    }
  )

  it('takes the header action row size when asked', () => {
    const { rerender } = render(
      <NetworkMenu label="Show posts from" active="all" links={HOME} />
    )
    expect(trigger().className).toMatch(/\bh-10\b/)

    rerender(
      <NetworkMenu
        label="Show posts from"
        active="all"
        links={HOME}
        inActionRow
      />
    )
    expect(trigger()).toHaveClass('h-(--control-h)')
    expect(trigger().className).not.toMatch(/\bh-(?:9|10)\b/)
  })
})
