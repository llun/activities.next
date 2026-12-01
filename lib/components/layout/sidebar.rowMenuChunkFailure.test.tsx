/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { type AnchorHTMLAttributes, type ReactNode } from 'react'

import { NavPreferencesProvider } from '@/lib/components/layout/nav-preferences-context'
import { Sidebar } from '@/lib/components/layout/sidebar'
import { layOutRows, pressAndMove, release } from '@/lib/testing/dragRows'

// The App Router's `next/dynamic` (React.lazy based), which rethrows a failed
// import as a render error; vitest otherwise resolves the Pages Router one.
vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))

vi.mock('@/lib/components/layout/nav-row-menu', () => ({
  get NavRowMenuContent(): never {
    throw new Error('Loading chunk failed')
  },
  get startDragReorder(): never {
    throw new Error('Loading chunk failed')
  }
}))

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    prefetch: _prefetch,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string
    prefetch?: boolean
    children: ReactNode
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}))

vi.mock('next/navigation', () => ({ usePathname: () => '/' }))

vi.mock('@/lib/client', () => ({ updateNavigationPreferences: vi.fn() }))

describe('Sidebar row menu when its chunk fails to load', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    layOutRows()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('says so under the row whose grip was pressed, and leaves the navigation as it is', async () => {
    render(
      <NavPreferencesProvider>
        <Sidebar lists={[]} />
      </NavPreferencesProvider>
    )
    const nav = screen.getAllByRole('navigation')[0]
    const grip = screen.getAllByRole('button', {
      name: 'Customize Search navigation'
    })[0]
    const rowLinks = () => nav.querySelectorAll('li[data-drag-id] > a').length
    expect(rowLinks()).toBe(10)

    // A press that would be a drag does nothing, and does not throw.
    pressAndMove(grip, 2)
    expect(grip).not.toHaveAttribute('data-drag')
    release(2)

    fireEvent.click(grip)

    const bubble = (await screen.findByText("Couldn't load")).closest(
      '[data-slot="alert"]'
    )
    // Out of flow, hung under the row, so no row moves to make room for it.
    expect(bubble).toHaveClass('absolute', 'right-0', 'top-full')
    expect(bubble?.closest('li')).toHaveAttribute('data-drag-id', 'search')
    expect(bubble?.closest('li')).toHaveClass('relative')
    expect(screen.getAllByText("Couldn't load")).toHaveLength(1)
    expect(rowLinks()).toBe(10)
  })
})
