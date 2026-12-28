/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'

import { createDeferred } from '@/lib/testing/deferred'

import { usePreparingFiles } from './usePreparingFiles'

describe('usePreparingFiles', () => {
  it('counts every batch down, a rejected one too', async () => {
    const { result } = renderHook(() => usePreparingFiles())
    const first = createDeferred<void>()
    const second = createDeferred<void>()
    act(() => {
      result.current.trackPreparing(first.promise)
      // Before the render.
      expect(result.current.isPreparingNow()).toBe(true)
      result.current.trackPreparing(second.promise)
    })
    await act(async () => first.reject(new Error('broken')))
    expect(result.current.isPreparing).toBe(true)
    await act(async () => second.resolve())
    expect(result.current.isPreparing).toBe(false)
    expect(result.current.isPreparingNow()).toBe(false)
  })

  it('still says so to a handler that has not seen the files land', async () => {
    const { result } = renderHook(() => usePreparingFiles())
    const work = createDeferred<void>()
    act(() => result.current.trackPreparing(work.promise))
    const { isPreparingNow } = result.current
    await act(async () => work.resolve())
    expect(isPreparingNow()).toBe(true)
    expect(result.current.isPreparingNow()).toBe(false)
  })
})
