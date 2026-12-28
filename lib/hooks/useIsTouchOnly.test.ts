/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'

import { useIsTouchOnly } from './useIsTouchOnly'

const COARSE = '(pointer: coarse)'
const FINE = '(any-pointer: fine)'
const PHONE_SIZED = '(max-width: 767px), (max-height: 500px)'

const mockMedia = (initial: string[]) => {
  let matching = initial
  const listeners = new Set<() => void>()
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matching.includes(query)
    },
    addEventListener: (_type: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) =>
      listeners.delete(listener)
  }))
  return {
    listeners,
    change: (next: string[]) =>
      act(() => {
        matching = next
        for (const listener of [...listeners]) listener()
      })
  }
}

describe('useIsTouchOnly', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['a phone', [COARSE, PHONE_SIZED], true],
    [
      'a phone with a stylus, upright or on its side',
      [COARSE, FINE, PHONE_SIZED],
      true
    ],
    ['a bare tablet', [COARSE], true],
    ['a tablet with a trackpad', [COARSE, FINE], false],
    ['a computer', [FINE], false],
    ['a narrow window on a computer', [FINE, PHONE_SIZED], false]
  ])('on %s', (_name, matching, expected) => {
    mockMedia(matching)
    expect(renderHook(() => useIsTouchOnly()).result.current).toBe(expected)
  })

  it('is false without matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined)
    expect(renderHook(() => useIsTouchOnly()).result.current).toBe(false)
  })

  it('follows a trackpad that is connected, until it unmounts', () => {
    const media = mockMedia([COARSE])
    const { result, unmount } = renderHook(() => useIsTouchOnly())
    expect(result.current).toBe(true)
    media.change([COARSE, FINE])
    expect(result.current).toBe(false)
    unmount()
    expect(media.listeners.size).toBe(0)
  })
})
