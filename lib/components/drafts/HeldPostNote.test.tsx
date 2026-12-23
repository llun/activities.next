/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { HeldPostNote } from './HeldPostNote'

const mockRefresh = vi.hoisted(() => vi.fn())
const route = vi.hoisted(() => ({ pathname: '/' }))
const router = vi.hoisted(() => ({ refresh: mockRefresh }))
vi.mock('next/navigation', () => ({
  usePathname: () => route.pathname,
  useRouter: () => router
}))

describe('HeldPostNote', () => {
  beforeEach(() => {
    // The note goes away by itself after a few seconds.
    vi.useFakeTimers()
    mockRefresh.mockReset()
    route.pathname = '/'
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['held', 'A moderator has to look at your post'],
    ['waiting', 'Your post is being checked'],
    ['released', 'Your post is being checked'],
    ['upheld', 'Your post was not published'],
    ['failed', 'Your post was not published']
  ] as const)('says what happens to a post that is %s', (state, text) => {
    render(<HeldPostNote held={{ state }} onDismiss={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent(text)
  })

  it('leads to Drafts, and goes away there', () => {
    const onDismiss = vi.fn()
    render(<HeldPostNote held={{ state: 'held' }} onDismiss={onDismiss} />)
    const link = screen.getByRole('link', { name: 'View' })
    expect(link).toHaveAttribute('href', '/drafts')
    fireEvent.click(link)
    expect(onDismiss).toHaveBeenCalled()
    expect(mockRefresh).not.toHaveBeenCalled()
  })

  it('reads the Drafts page again when it is open', () => {
    route.pathname = '/drafts'
    render(<HeldPostNote held={{ state: 'held' }} onDismiss={vi.fn()} />)
    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('link')).toBeNull()
  })
})
