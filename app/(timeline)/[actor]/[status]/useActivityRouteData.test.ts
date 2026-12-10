/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  type FitnessRouteDataResponse,
  getFitnessRouteData
} from '@/lib/client/fitnessRoutes'
import { ApiRequestError } from '@/lib/client/http'

import {
  ROUTE_DATA_ERROR_MESSAGE,
  ROUTE_DATA_SILENT_RETRY_MS,
  ROUTE_DATA_UNAVAILABLE_MESSAGE,
  useActivityRouteData
} from './useActivityRouteData'

vi.mock('@/lib/client/fitnessRoutes', () => ({
  getFitnessRouteData: vi.fn()
}))

const mockGetFitnessRouteData = vi.mocked(getFitnessRouteData)

const sampleRouteData = (duration: number): FitnessRouteDataResponse => ({
  samples: [{ lat: 13.7, lng: 100.5, elapsedSeconds: 0 }],
  totalDurationSeconds: duration
})

describe('useActivityRouteData', () => {
  beforeEach(() => {
    mockGetFitnessRouteData.mockReset()
  })

  it('tries a failed load once more on its own, then reports the failure', async () => {
    mockGetFitnessRouteData
      .mockRejectedValueOnce(new Error('network error'))
      .mockRejectedValueOnce(new Error('network error'))

    const { result } = renderHook(() => useActivityRouteData('fit-1'))

    expect(result.current.isLoading).toBe(true)
    expect(result.current.error).toBeNull()
    expect(result.current.data).toBeNull()

    await waitFor(() =>
      expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(1)
    )
    // The first failure says nothing: the page still shows it loading.
    expect(result.current.isLoading).toBe(true)
    expect(result.current.error).toBeNull()

    await waitFor(
      () => {
        expect(result.current.isLoading).toBe(false)
      },
      { timeout: ROUTE_DATA_SILENT_RETRY_MS * 3 }
    )
    expect(result.current.error).toBe(ROUTE_DATA_ERROR_MESSAGE)
    expect(result.current.data).toBeNull()
    expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(2)
    expect(mockGetFitnessRouteData).toHaveBeenLastCalledWith('fit-1')

    let resolveRetry!: (value: FitnessRouteDataResponse) => void
    mockGetFitnessRouteData.mockImplementationOnce(
      () =>
        new Promise<FitnessRouteDataResponse>((resolve) => {
          resolveRetry = resolve
        })
    )

    act(() => {
      result.current.retry()
    })

    expect(result.current.isLoading).toBe(true)
    expect(result.current.error).toBeNull()
    expect(result.current.data).toBeNull()
    expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(3)
    expect(mockGetFitnessRouteData).toHaveBeenLastCalledWith('fit-1')

    const payload = sampleRouteData(1800)
    await act(async () => {
      resolveRetry(payload)
    })

    expect(result.current.isLoading).toBe(false)
    expect(result.current.error).toBeNull()
    expect(result.current.data).toEqual(payload)
  })

  it('quietly recovers when the second try lands', async () => {
    const payload = sampleRouteData(600)
    mockGetFitnessRouteData
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(payload)

    const { result } = renderHook(() => useActivityRouteData('fit-1'))

    await waitFor(() => expect(result.current.data).toEqual(payload), {
      timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
    })
    expect(result.current.error).toBeNull()
  })

  it("answers a reader's Retry at once, without a quiet second try", async () => {
    mockGetFitnessRouteData.mockRejectedValue(new Error('network error'))
    const { result } = renderHook(() => useActivityRouteData('fit-1'))
    await waitFor(() => expect(result.current.error).not.toBeNull(), {
      timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
    })
    expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(2)

    act(() => {
      result.current.retry()
    })
    await waitFor(() =>
      expect(result.current.error).toBe(ROUTE_DATA_ERROR_MESSAGE)
    )
    expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(3)
  })

  it('does not retry an answer that would come back the same', async () => {
    mockGetFitnessRouteData.mockRejectedValue(
      new ApiRequestError('Not found', 404)
    )
    const { result } = renderHook(() => useActivityRouteData('fit-1'))

    await waitFor(() => expect(result.current.error).not.toBeNull())
    expect(result.current.error).toBe(ROUTE_DATA_UNAVAILABLE_MESSAGE)
    expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(1)
  })

  it.each([503, 429, 408])(
    'retries a %i quietly, since another try could answer',
    async (status) => {
      const payload = sampleRouteData(300)
      mockGetFitnessRouteData
        .mockRejectedValueOnce(new ApiRequestError('busy', status))
        .mockResolvedValueOnce(payload)
      const { result } = renderHook(() => useActivityRouteData('fit-1'))

      await waitFor(() => expect(result.current.data).toEqual(payload), {
        timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
      })
      expect(result.current.error).toBeNull()
    }
  )

  it('treats a recording as an ordinary load again after its Retry was left before it landed', async () => {
    mockGetFitnessRouteData.mockRejectedValue(new Error('network error'))
    const { result, rerender } = renderHook(
      ({ fileId }: { fileId: string }) => useActivityRouteData(fileId),
      { initialProps: { fileId: 'fit-a' } }
    )
    await waitFor(() => expect(result.current.error).not.toBeNull(), {
      timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
    })

    // Retry on A stays pending; the reader moves to B and straight back.
    mockGetFitnessRouteData.mockReset()
    mockGetFitnessRouteData.mockImplementation(() => new Promise(() => {}))
    act(() => {
      result.current.retry()
    })
    rerender({ fileId: 'fit-b' })
    expect(result.current.afterRetry).toBe(false)

    mockGetFitnessRouteData.mockReset()
    mockGetFitnessRouteData
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce(sampleRouteData(90))
    rerender({ fileId: 'fit-a' })
    expect(result.current.afterRetry).toBe(false)
    await waitFor(() => expect(result.current.data).not.toBeNull(), {
      timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
    })
    expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(2)
    expect(result.current.afterRetry).toBe(false)
  })

  it('does not mark a later visit after a Retry that failed', async () => {
    mockGetFitnessRouteData.mockRejectedValue(new Error('network error'))
    const { result, rerender } = renderHook(
      ({ fileId }: { fileId: string }) => useActivityRouteData(fileId),
      { initialProps: { fileId: 'fit-a' } }
    )
    await waitFor(() => expect(result.current.error).not.toBeNull(), {
      timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
    })
    act(() => {
      result.current.retry()
    })
    await waitFor(() => expect(result.current.error).not.toBeNull())
    expect(result.current.afterRetry).toBe(true)

    // B never lands; the reader comes straight back to A.
    mockGetFitnessRouteData.mockReset()
    mockGetFitnessRouteData.mockImplementation(() => new Promise(() => {}))
    rerender({ fileId: 'fit-b' })
    rerender({ fileId: 'fit-a' })
    expect(result.current.afterRetry).toBe(false)
  })

  it('stops the quiet retry when the page moves on during the wait', async () => {
    vi.useFakeTimers()
    try {
      mockGetFitnessRouteData.mockRejectedValueOnce(new Error('network error'))
      const { unmount } = renderHook(() => useActivityRouteData('fit-1'))
      await act(async () => {})
      expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(1)

      unmount()
      await act(async () => {
        vi.advanceTimersByTime(ROUTE_DATA_SILENT_RETRY_MS * 2)
      })
      expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks only the load a Retry started, and not a later visit to that recording', async () => {
    mockGetFitnessRouteData.mockRejectedValue(new Error('network error'))
    const { result, rerender } = renderHook(
      ({ fileId }: { fileId: string }) => useActivityRouteData(fileId),
      { initialProps: { fileId: 'fit-a' } }
    )
    await waitFor(() => expect(result.current.error).not.toBeNull(), {
      timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
    })
    expect(result.current.afterRetry).toBe(false)

    mockGetFitnessRouteData.mockReset()
    mockGetFitnessRouteData.mockResolvedValue(sampleRouteData(60))
    act(() => {
      result.current.retry()
    })
    expect(result.current.afterRetry).toBe(true)
    await waitFor(() => expect(result.current.data).not.toBeNull())
    expect(result.current.afterRetry).toBe(true)

    rerender({ fileId: 'fit-b' })
    expect(result.current.afterRetry).toBe(false)
    await waitFor(() => expect(result.current.data).not.toBeNull())
    expect(result.current.afterRetry).toBe(false)

    // Back on the retried recording: an ordinary load again, with its quiet
    // retry.
    mockGetFitnessRouteData.mockReset()
    mockGetFitnessRouteData
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce(sampleRouteData(90))
    rerender({ fileId: 'fit-a' })
    await waitFor(() => expect(result.current.data).not.toBeNull(), {
      timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
    })
    expect(result.current.error).toBeNull()
    expect(result.current.afterRetry).toBe(false)
    expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(2)
  })

  it('drops a late response from an earlier file, and retries the current file', async () => {
    let resolveFileA!: (value: FitnessRouteDataResponse) => void
    let resolveFileB!: (value: FitnessRouteDataResponse) => void

    mockGetFitnessRouteData
      .mockImplementationOnce(
        () =>
          new Promise<FitnessRouteDataResponse>((resolve) => {
            resolveFileA = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<FitnessRouteDataResponse>((resolve) => {
            resolveFileB = resolve
          })
      )

    const { result, rerender } = renderHook(
      ({ fileId }: { fileId: string | null }) => useActivityRouteData(fileId),
      { initialProps: { fileId: 'fit-a' } }
    )

    expect(mockGetFitnessRouteData).toHaveBeenCalledWith('fit-a')

    // Switch to file B before file A resolves.
    rerender({ fileId: 'fit-b' })
    expect(mockGetFitnessRouteData).toHaveBeenCalledWith('fit-b')

    const payloadA = sampleRouteData(1200)
    const payloadB = sampleRouteData(2400)

    await act(async () => {
      resolveFileA(payloadA)
    })

    // File A's late response is dropped; file B is still loading.
    expect(result.current.isLoading).toBe(true)
    expect(result.current.data).toBeNull()

    await act(async () => {
      resolveFileB(payloadB)
    })

    expect(result.current.isLoading).toBe(false)
    expect(result.current.data).toEqual(payloadB)

    // Retrying now re-fetches file B, never file A.
    const refreshedB = sampleRouteData(2500)
    mockGetFitnessRouteData.mockResolvedValueOnce(refreshedB)

    act(() => {
      result.current.retry()
    })

    expect(mockGetFitnessRouteData).toHaveBeenLastCalledWith('fit-b')
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })
    expect(result.current.data).toEqual(refreshedB)
  })

  describe('with route data rendered with the page', () => {
    const seeded = sampleRouteData(1800)
    const initial = { fitnessFileId: 'fit-a', data: seeded }

    it('starts loaded and does not fetch it again', async () => {
      const { result } = renderHook(() =>
        useActivityRouteData('fit-a', initial)
      )

      expect(result.current.isLoading).toBe(false)
      expect(result.current.data).toBe(seeded)
      await act(async () => {})
      expect(mockGetFitnessRouteData).not.toHaveBeenCalled()
    })

    it('fetches another recording, and reuses the page data on the way back', async () => {
      const payloadB = sampleRouteData(900)
      mockGetFitnessRouteData.mockResolvedValueOnce(payloadB)
      const { result, rerender } = renderHook(
        ({ fileId }) => useActivityRouteData(fileId, initial),
        { initialProps: { fileId: 'fit-a' } }
      )

      rerender({ fileId: 'fit-b' })
      expect(result.current.isLoading).toBe(true)
      await waitFor(() => expect(result.current.data).toBe(payloadB))
      expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(1)
      expect(mockGetFitnessRouteData).toHaveBeenLastCalledWith('fit-b')

      rerender({ fileId: 'fit-a' })
      await waitFor(() => expect(result.current.data).toBe(seeded))
      expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(1)
    })

    it('fetches on Retry', async () => {
      const refreshed = sampleRouteData(1700)
      mockGetFitnessRouteData.mockResolvedValueOnce(refreshed)
      const { result } = renderHook(() =>
        useActivityRouteData('fit-a', initial)
      )

      act(() => {
        result.current.retry()
      })

      expect(mockGetFitnessRouteData).toHaveBeenLastCalledWith('fit-a')
      await waitFor(() => expect(result.current.data).toBe(refreshed))
    })

    it('still reuses the page data after a Retry on another recording', async () => {
      mockGetFitnessRouteData
        .mockRejectedValueOnce(new Error('boom'))
        .mockRejectedValueOnce(new Error('boom'))
      const payloadB = sampleRouteData(900)
      mockGetFitnessRouteData.mockResolvedValueOnce(payloadB)
      const { result, rerender } = renderHook(
        ({ fileId }) => useActivityRouteData(fileId, initial),
        { initialProps: { fileId: 'fit-a' } }
      )

      rerender({ fileId: 'fit-b' })
      await waitFor(() => expect(result.current.error).not.toBeNull(), {
        timeout: ROUTE_DATA_SILENT_RETRY_MS * 3
      })
      act(() => {
        result.current.retry()
      })
      await waitFor(() => expect(result.current.data).toBe(payloadB))
      expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(3)

      rerender({ fileId: 'fit-a' })
      await waitFor(() => expect(result.current.data).toBe(seeded))
      expect(mockGetFitnessRouteData).toHaveBeenCalledTimes(3)
    })

    it('ignores page data for a different recording', async () => {
      const payloadB = sampleRouteData(900)
      mockGetFitnessRouteData.mockResolvedValueOnce(payloadB)
      const { result } = renderHook(() =>
        useActivityRouteData('fit-b', initial)
      )

      expect(result.current.isLoading).toBe(true)
      await waitFor(() => expect(result.current.data).toBe(payloadB))
    })
  })
})
