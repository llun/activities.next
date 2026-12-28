/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'

import { useAddressParams } from './useAddressParams'

const mockSearch = vi.hoisted(() => ({ current: '' }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearch.current
}))

const NAMES = ['sport', 'year'] as const

const goTo = (search: string) => {
  window.history.replaceState(null, '', `/fitness/heatmap${search}`)
  mockSearch.current = search
}

describe('useAddressParams', () => {
  it('writes a change into the address without a history entry, and drops a default', () => {
    goTo('?other=1&year=2025')
    const { result } = renderHook(() =>
      useAddressParams(NAMES, { sport: null, year: '2025' })
    )
    const entries = window.history.length

    act(() => result.current[1]({ sport: 'trail run' }))
    expect(result.current[0]).toEqual({ sport: 'trail run', year: '2025' })
    expect(window.location.search).toBe('?other=1&year=2025&sport=trail+run')

    act(() => result.current[1]({ sport: null, year: null }))
    expect(window.location.search).toBe('?other=1')
    expect(window.history.length).toBe(entries)
  })

  it('never writes the router’s own history state back', () => {
    goTo('')
    window.history.replaceState({ __NA: true }, '')
    const { result } = renderHook(() =>
      useAddressParams(NAMES, { sport: null, year: null })
    )
    act(() => result.current[1]({ year: '2024' }))
    expect(window.history.state).toBeNull()
  })

  it('reads the address over an older first render, and follows it when it moves', () => {
    // Back shows the page as the server first drew it, before the change.
    goTo('?year=2024')
    const { result, rerender } = renderHook(() =>
      useAddressParams(NAMES, { sport: 'ride', year: null })
    )
    expect(result.current[0]).toEqual({ sport: null, year: '2024' })

    goTo('')
    rerender()
    expect(result.current[0]).toEqual({ sport: null, year: null })
  })

  it('reads a repeated parameter as none', () => {
    goTo('?year=2024&year=2025')
    const { result } = renderHook(() => useAddressParams(NAMES))
    expect(result.current[0]).toEqual({ sport: null, year: null })
  })
})
