/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { usePathname } from 'next/navigation'

import Layout from './layout'

vi.mock('next/navigation', () => ({
  usePathname: vi.fn()
}))

const renderLayout = () =>
  render(
    <Layout>
      <div>content</div>
    </Layout>
  )

describe('Fitness Layout', () => {
  // The trigger always reflects the most-specific matching tab. '/fitness'
  // (Overview) is a prefix of every nested path but must never win over the
  // deeper tab — see the /fitness/heatmap and /fitness/files cases.
  it.each([
    ['/fitness', 'Overview'],
    ['/fitness/records', 'Records'],
    ['/fitness/training', 'Training'],
    ['/fitness/gear', 'Gear'],
    ['/fitness/heatmap', 'Heatmaps'],
    ['/fitness/routes', 'Routes'],
    ['/fitness/routes/new', 'Routes'],
    ['/fitness/routes/abc', 'Routes'],
    ['/fitness/routes/abc/edit', 'Routes'],
    ['/fitness/files', 'Files'],
    ['/fitness/zones', 'Zones'],
    ['/fitness/privacy', 'Privacy'],
    ['/fitness/connections', 'Connections'],
    ['/fitness/connections/strava', 'Connections'],
    ['/fitness/connections/wahoo', 'Connections'],
    ['/fitness/files/abc123', 'Files'],
    ['/fitness/gear/abc123', 'Gear']
  ])('reflects the active tab in the dropdown trigger on %s', (path, label) => {
    ;(usePathname as jest.Mock).mockReturnValue(path)
    renderLayout()

    const nav = screen.getByRole('navigation', { name: 'Fitness' })
    expect(within(nav).getByRole('button')).toHaveTextContent(label)
  })

  // Open the Radix menu the same way the rest of the suite does (keyboard, since
  // jsdom has no pointer layout), then assert the items the rail used to expose.
  // Scope to the open menu so the test fails loudly if items ever render outside
  // an opened dropdown.
  it('renders the section-level Fitness header above the dropdown nav', () => {
    ;(usePathname as jest.Mock).mockReturnValue('/fitness')
    renderLayout()

    const heading = screen.getByRole('heading', { name: 'Fitness' })
    const nav = screen.getByRole('navigation', { name: 'Fitness' })

    // The shared "Fitness" header must precede the dropdown nav so the section
    // leads with the same full-width chrome the other top-level routes use.
    expect(
      heading.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      screen.getByText('Your training activity and settings.')
    ).toBeInTheDocument()
  })

  it('renders every section as a menu item when the dropdown is opened', async () => {
    ;(usePathname as jest.Mock).mockReturnValue('/fitness')
    renderLayout()

    const nav = screen.getByRole('navigation', { name: 'Fitness' })
    fireEvent.keyDown(within(nav).getByRole('button'), { key: 'ArrowDown' })

    const menu = await screen.findByRole('menu')
    // In this order: Routes right after Heatmaps.
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual([
      'Overview',
      'Records',
      'Training',
      'Gear',
      'Heatmaps',
      'Routes',
      'Files',
      'Zones',
      'Privacy',
      'Connections'
    ])
  })

  it('links Records to its page', async () => {
    ;(usePathname as jest.Mock).mockReturnValue('/fitness/records')
    renderLayout()

    const nav = screen.getByRole('navigation', { name: 'Fitness' })
    fireEvent.keyDown(within(nav).getByRole('button'), { key: 'ArrowDown' })

    const menu = await screen.findByRole('menu')
    const records = within(menu).getByRole('menuitem', { name: 'Records' })
    expect(records).toHaveAttribute('href', '/fitness/records')
    expect(records).toHaveAttribute('aria-current', 'page')
  })

  it('marks the active section as current in the opened dropdown', async () => {
    ;(usePathname as jest.Mock).mockReturnValue('/fitness/connections')
    renderLayout()

    const nav = screen.getByRole('navigation', { name: 'Fitness' })
    fireEvent.keyDown(within(nav).getByRole('button'), { key: 'ArrowDown' })

    const menu = await screen.findByRole('menu')
    const active = within(menu).getByRole('menuitem', { name: 'Connections' })
    expect(active).toHaveAttribute('aria-current', 'page')
    expect(active).toHaveAttribute('href', '/fitness/connections')
    expect(
      within(menu).getByRole('menuitem', { name: 'Overview' })
    ).not.toHaveAttribute('aria-current')
  })
})
