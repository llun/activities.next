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
import { type AnchorHTMLAttributes, type ReactNode } from 'react'

import { NavPreferencesProvider } from '@/lib/components/layout/nav-preferences-context'
import { Sidebar } from '@/lib/components/layout/sidebar'
import {
  dragRows,
  layOutRows,
  pressAndMove,
  release
} from '@/lib/testing/dragRows'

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

const mockUpdateNavigationPreferences = vi.fn()
vi.mock('@/lib/client', () => ({
  updateNavigationPreferences: (input: unknown) =>
    mockUpdateNavigationPreferences(input)
}))

// The menu a grip opens, and the drag it starts, are a chunk of their own.
// Here nothing has loaded it yet: the idle load never comes, so the first
// press of a grip is what asks for it.
describe('Sidebar row menu before its chunk has arrived', () => {
  beforeEach(() => {
    vi.stubGlobal('requestIdleCallback', () => 1)
    vi.stubGlobal('cancelIdleCallback', () => undefined)
    mockUpdateNavigationPreferences.mockResolvedValue(true)
    layOutRows()
  })

  afterEach(() => {
    // The sidebar gives up its idle load as it unmounts, which needs the stub.
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('takes the first press as a click, opens the menu once it is here, and drags from then on', async () => {
    render(
      <NavPreferencesProvider>
        <Sidebar lists={[]} />
      </NavPreferencesProvider>
    )
    const nav = screen.getAllByRole('navigation')[0]
    const grip = screen.getAllByRole('button', {
      name: 'Search sidebar options'
    })[0]
    const labels = () =>
      Array.from(nav.querySelectorAll('li[data-drag-id]'), (row) =>
        row.getAttribute('data-drag-id')
      )

    // The drag is not here yet, so the press moves nothing.
    pressAndMove(grip, 2)
    expect(grip).not.toHaveAttribute('data-drag')
    expect(grip.closest('li')?.style.transform).toBe('')
    release(2)
    expect(labels().slice(0, 3)).toEqual([
      'timeline',
      'search',
      'notifications'
    ])

    // Its click still asks for the menu, which shows when the chunk does.
    fireEvent.click(grip)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(
      await screen.findByRole('menuitem', { name: 'Edit sidebar' })
    ).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    )

    // And the same press that asked for the chunk brought the drag with it.
    await vi.dynamicImportSettled()
    await act(async () => {})
    dragRows(grip, 2)

    expect(labels().slice(0, 4)).toEqual([
      'timeline',
      'notifications',
      'explore',
      'search'
    ])
    await waitFor(() =>
      expect(mockUpdateNavigationPreferences).toHaveBeenCalledTimes(1)
    )
  })
})
