/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'

import { useIsDarkTheme } from './useIsDarkTheme'

describe('useIsDarkTheme', () => {
  afterEach(() => {
    document.documentElement.classList.remove('dark')
  })

  it('reads the dark class on the page', () => {
    document.documentElement.classList.add('dark')
    const { result } = renderHook(() => useIsDarkTheme())
    expect(result.current).toBe(true)
  })

  it('follows the theme as it changes', async () => {
    const { result } = renderHook(() => useIsDarkTheme())
    expect(result.current).toBe(false)

    await act(async () => {
      document.documentElement.classList.add('dark')
      // MutationObserver callbacks run as a microtask.
      await Promise.resolve()
    })
    expect(result.current).toBe(true)

    await act(async () => {
      document.documentElement.classList.remove('dark')
      await Promise.resolve()
    })
    expect(result.current).toBe(false)
  })
})
