/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { type AnchorHTMLAttributes, type ReactNode } from 'react'

import { NavPreferencesProvider } from '@/lib/components/layout/nav-preferences-context'
import { Sidebar } from '@/lib/components/layout/sidebar'
import { dragRows, layOutRows } from '@/lib/testing/dragRows'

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

// A finger cannot hover, so nothing but the sidebar itself can fetch the drag
// before a grip is first pressed. The tests run in this order: the first one
// must find the chunk not yet loaded.
describe('Sidebar row menu chunk at idle', () => {
  const IDLE_HANDLE = 7
  let whenIdle: (() => void) | undefined
  const cancelIdle = vi.fn()

  beforeEach(() => {
    whenIdle = undefined
    cancelIdle.mockClear()
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      whenIdle = callback
      return IDLE_HANDLE
    })
    vi.stubGlobal('cancelIdleCallback', cancelIdle)
    mockUpdateNavigationPreferences.mockResolvedValue(true)
    layOutRows()
  })

  afterEach(() => {
    // The sidebar gives up its idle load as it unmounts, which needs the stub.
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const renderSidebar = () =>
    render(
      <NavPreferencesProvider>
        <Sidebar variant="drawer" lists={[]} />
      </NavPreferencesProvider>
    )

  it('has the drag ready for a first press once the sidebar has been idle', async () => {
    renderSidebar()
    expect(whenIdle).toBeTypeOf('function')

    await act(async () => {
      whenIdle?.()
      await vi.dynamicImportSettled()
    })
    // No grip has been touched: only the idle load can have fetched the drag.
    dragRows(
      screen.getByRole('button', { name: 'Customize Search navigation' }),
      2,
      { pointerType: 'touch' }
    )

    await waitFor(() =>
      expect(mockUpdateNavigationPreferences).toHaveBeenCalledTimes(1)
    )
    const [{ navOrder }] = mockUpdateNavigationPreferences.mock.calls[0]
    expect(navOrder.slice(0, 4)).toEqual([
      'timeline',
      'explore',
      'messages',
      'search'
    ])
  })

  it('gives up the idle load when the sidebar goes away first', () => {
    const { unmount } = renderSidebar()
    expect(cancelIdle).not.toHaveBeenCalled()

    unmount()

    expect(cancelIdle).toHaveBeenCalledTimes(1)
    expect(cancelIdle).toHaveBeenCalledWith(IDLE_HANDLE)
  })
})
