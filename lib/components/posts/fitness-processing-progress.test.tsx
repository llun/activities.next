/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'

import { getFitnessProcessingState, getStatusForWeb } from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import {
  getRefreshedStatus,
  resetRefreshedStatusesForTesting
} from '@/lib/client/refreshedStatuses'
import { StatusNote, StatusType } from '@/lib/types/domain/status'

import {
  FitnessProcessingProgress,
  getFitnessPollDelayMs
} from './fitness-processing-progress'

const mockRefresh = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: mockRefresh
  })
}))

vi.mock('@/lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client')>()),
  getFitnessProcessingState: vi.fn(),
  getStatusForWeb: vi.fn()
}))

const mockGetState = getFitnessProcessingState as jest.MockedFunction<
  typeof getFitnessProcessingState
>
const mockGetStatusForWeb = getStatusForWeb as jest.MockedFunction<
  typeof getStatusForWeb
>

const makeStatus = (id: string): StatusNote => ({
  id,
  url: `https://llun.test/@alice/${id}`,
  actorId: 'https://llun.test/users/alice',
  actor: null,
  type: StatusType.enum.Note,
  text: 'finished',
  summary: null,
  to: [],
  cc: [],
  edits: [],
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  isLocalActor: true,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: [],
  createdAt: 1_000,
  updatedAt: 1_000
})

describe('getFitnessPollDelayMs', () => {
  it('polls every 3s for the first minute, 10s to five minutes, then 30s', () => {
    expect(getFitnessPollDelayMs(0)).toBe(3_000)
    expect(getFitnessPollDelayMs(59_999)).toBe(3_000)
    expect(getFitnessPollDelayMs(60_000)).toBe(10_000)
    expect(getFitnessPollDelayMs(299_999)).toBe(10_000)
    expect(getFitnessPollDelayMs(300_000)).toBe(30_000)
  })
})

describe('FitnessProcessingProgress', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetRefreshedStatusesForTesting()
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    delete (document as { hidden?: boolean }).hidden
  })

  it('shows the queued stage label and a progress bar', () => {
    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="pending"
      />
    )

    expect(screen.getByText('Waiting to process…')).toBeInTheDocument()
    // The bar repeats the status line, so it is hidden from assistive tech.
    expect(screen.getByRole('progressbar', { hidden: true })).toHaveAttribute(
      'aria-hidden',
      'true'
    )
  })

  it('advances the stage label as the file moves from pending to processing', async () => {
    mockGetState.mockResolvedValue({
      processingStatus: 'processing',
      processingStuck: false,
      hasMapData: false
    })

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="pending"
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)

    await waitFor(() => {
      expect(screen.getByText('Processing the file…')).toBeInTheDocument()
    })
    expect(mockRefresh).not.toHaveBeenCalled()
  })

  it('backs off from 3s to 10s to 30s as the wait grows', async () => {
    mockGetState.mockResolvedValue({
      processingStatus: 'processing',
      processingStuck: false,
      hasMapData: false
    })

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    // 3s cadence up to the first minute: 20 polls at 3s.
    for (let index = 0; index < 20; index += 1) {
      await vi.advanceTimersByTimeAsync(3_000)
    }
    expect(mockGetState).toHaveBeenCalledTimes(20)

    // 10s cadence from one minute to five: 24 polls at 10s.
    for (let index = 0; index < 24; index += 1) {
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(mockGetState).toHaveBeenCalledTimes(44)

    // 30s cadence after five minutes.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockGetState).toHaveBeenCalledTimes(44)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mockGetState).toHaveBeenCalledTimes(45)
  })

  it('pauses while the tab is hidden and polls at once when it is visible', async () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden
    })
    mockGetState.mockResolvedValue({
      processingStatus: 'processing',
      processingStuck: false,
      hasMapData: false
    })

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    hidden = true
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockGetState).not.toHaveBeenCalled()

    hidden = false
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(mockGetState).toHaveBeenCalledTimes(1)
  })

  it('fetches and publishes the finished status, then refreshes the page', async () => {
    const refreshed = makeStatus('status-1')
    mockGetState.mockResolvedValue({
      processingStatus: 'completed',
      processingStuck: false,
      hasMapData: true
    })
    mockGetStatusForWeb.mockResolvedValue(refreshed)

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)

    await waitFor(() => {
      expect(mockRefresh).toHaveBeenCalledTimes(1)
    })
    expect(mockGetStatusForWeb).toHaveBeenCalledWith('status-1')
    expect(getRefreshedStatus('status-1')).toBe(refreshed)
  })

  it('refreshes the post when the file becomes stuck', async () => {
    mockGetState.mockResolvedValue({
      processingStatus: 'processing',
      processingStuck: true,
      hasMapData: false
    })
    mockGetStatusForWeb.mockResolvedValue(makeStatus('status-1'))

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)

    await waitFor(() => {
      expect(mockRefresh).toHaveBeenCalledTimes(1)
    })
  })

  it('stops polling after reaching a terminal state', async () => {
    mockGetState.mockResolvedValue({
      processingStatus: 'completed',
      processingStuck: false,
      hasMapData: true
    })
    mockGetStatusForWeb.mockResolvedValue(makeStatus('status-1'))

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    await vi.advanceTimersByTimeAsync(30_000)

    // A single terminal poll triggers exactly one refresh; no rescheduling.
    expect(mockGetState).toHaveBeenCalledTimes(1)
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it('stops polling when the status has no fitness file', async () => {
    mockGetState.mockResolvedValue(null)

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(mockGetState).toHaveBeenCalledTimes(1)
    expect(mockGetStatusForWeb).not.toHaveBeenCalled()
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it('stops polling when the status is gone', async () => {
    mockGetState.mockRejectedValue(new ApiRequestError('Not Found', 404))

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(mockGetState).toHaveBeenCalledTimes(1)
    expect(mockRefresh).not.toHaveBeenCalled()
  })

  it('keeps polling when the terminal status fetch fails transiently', async () => {
    const refreshed = makeStatus('status-1')
    mockGetState.mockResolvedValue({
      processingStatus: 'completed',
      processingStuck: false,
      hasMapData: true
    })
    mockGetStatusForWeb
      .mockRejectedValueOnce(new ApiRequestError('Server error', 500))
      .mockResolvedValueOnce(refreshed)

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)
    await waitFor(() => expect(mockGetStatusForWeb).toHaveBeenCalledTimes(1))
    expect(mockRefresh).not.toHaveBeenCalled()
    expect(getRefreshedStatus('status-1')).toBeNull()

    // The next poll repeats the terminal check and the fetch.
    await vi.advanceTimersByTimeAsync(3_000)
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1))
    expect(mockGetState).toHaveBeenCalledTimes(2)
    expect(getRefreshedStatus('status-1')).toBe(refreshed)
  })

  it('does not schedule another poll when the tab hides mid-flight', async () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden
    })
    let resolvePoll: (value: {
      processingStatus: 'processing'
      processingStuck: boolean
      hasMapData: boolean
    }) => void = () => {}
    mockGetState.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePoll = resolve
        })
    )

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
      />
    )

    // The first poll starts at 3s and stays in flight.
    await vi.advanceTimersByTimeAsync(3_000)
    expect(mockGetState).toHaveBeenCalledTimes(1)

    hidden = true
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await act(async () => {
      resolvePoll({
        processingStatus: 'processing',
        processingStuck: false,
        hasMapData: false
      })
    })

    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockGetState).toHaveBeenCalledTimes(1)

    hidden = false
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(mockGetState).toHaveBeenCalledTimes(2)
  })

  it('detaches the visibility listener and calls onSettled once after a terminal poll', async () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden
    })
    const addSpy = vi.spyOn(document, 'addEventListener')
    const removeSpy = vi.spyOn(document, 'removeEventListener')
    try {
      const onSettled = vi.fn()
      const refreshed = makeStatus('status-1')
      mockGetState.mockResolvedValue({
        processingStatus: 'failed',
        processingStuck: false,
        hasMapData: false
      })
      mockGetStatusForWeb.mockResolvedValue(refreshed)

      render(
        <FitnessProcessingProgress
          statusId="status-1"
          initialProcessingStatus="processing"
          onSettled={onSettled}
        />
      )

      const visibilityListener = addSpy.mock.calls.find(
        ([type]) => type === 'visibilitychange'
      )?.[1]
      expect(visibilityListener).toEqual(expect.any(Function))

      await vi.advanceTimersByTimeAsync(3_000)

      expect(mockGetState).toHaveBeenCalledTimes(1)
      expect(mockRefresh).toHaveBeenCalledTimes(1)
      expect(removeSpy).toHaveBeenCalledWith(
        'visibilitychange',
        visibilityListener
      )

      hidden = true
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      hidden = false
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })

      expect(mockGetState).toHaveBeenCalledTimes(1)
      expect(mockRefresh).toHaveBeenCalledTimes(1)
      expect(onSettled).toHaveBeenCalledTimes(1)
      expect(onSettled).toHaveBeenCalledWith(refreshed)
    } finally {
      addSpy.mockRestore()
      removeSpy.mockRestore()
    }
  })

  it('detaches the visibility listener and calls onSettled once after a 404', async () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden
    })
    const addSpy = vi.spyOn(document, 'addEventListener')
    const removeSpy = vi.spyOn(document, 'removeEventListener')
    try {
      const onSettled = vi.fn()
      mockGetState.mockRejectedValue(new ApiRequestError('Not Found', 404))

      render(
        <FitnessProcessingProgress
          statusId="status-1"
          initialProcessingStatus="processing"
          onSettled={onSettled}
        />
      )

      const visibilityListener = addSpy.mock.calls.find(
        ([type]) => type === 'visibilitychange'
      )?.[1]
      expect(visibilityListener).toEqual(expect.any(Function))

      await vi.advanceTimersByTimeAsync(3_000)

      expect(mockGetState).toHaveBeenCalledTimes(1)
      expect(mockRefresh).not.toHaveBeenCalled()
      expect(removeSpy).toHaveBeenCalledWith(
        'visibilitychange',
        visibilityListener
      )

      hidden = true
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      hidden = false
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })

      expect(mockGetState).toHaveBeenCalledTimes(1)
      expect(mockRefresh).not.toHaveBeenCalled()
      expect(onSettled).toHaveBeenCalledTimes(1)
      expect(onSettled).toHaveBeenCalledWith(null)
    } finally {
      addSpy.mockRestore()
      removeSpy.mockRestore()
    }
  })

  it('calls onSettled once when the status has no fitness file', async () => {
    const onSettled = vi.fn()
    mockGetState.mockResolvedValue(null)

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
        onSettled={onSettled}
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)

    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledWith(null)
  })

  it('calls onSettled with null when getStatusForWeb returns null on a terminal poll', async () => {
    const onSettled = vi.fn()
    mockGetState.mockResolvedValue({
      processingStatus: 'completed',
      processingStuck: false,
      hasMapData: true
    })
    mockGetStatusForWeb.mockResolvedValue(null)

    render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
        onSettled={onSettled}
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)

    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledWith(null)
  })

  it('does not call onSettled when unmounted before settling', async () => {
    const onSettled = vi.fn()
    let resolvePoll: (value: {
      processingStatus: 'completed'
      processingStuck: boolean
      hasMapData: boolean
    }) => void = () => {}
    mockGetState.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePoll = resolve
        })
    )

    const { unmount } = render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
        onSettled={onSettled}
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)
    unmount()

    await act(async () => {
      resolvePoll({
        processingStatus: 'completed',
        processingStuck: false,
        hasMapData: true
      })
    })

    expect(onSettled).not.toHaveBeenCalled()
    expect(mockRefresh).not.toHaveBeenCalled()
  })

  it('does not publish or refresh when unmounted while fetching the terminal status', async () => {
    const onSettled = vi.fn()
    let resolveStatus: (value: StatusNote | null) => void = () => {}
    mockGetState.mockResolvedValue({
      processingStatus: 'completed',
      processingStuck: false,
      hasMapData: true
    })
    mockGetStatusForWeb.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve
        })
    )

    const { unmount } = render(
      <FitnessProcessingProgress
        statusId="status-1"
        initialProcessingStatus="processing"
        onSettled={onSettled}
      />
    )

    await vi.advanceTimersByTimeAsync(3_000)
    expect(mockGetStatusForWeb).toHaveBeenCalledTimes(1)
    unmount()

    await act(async () => {
      resolveStatus(makeStatus('status-1'))
    })

    expect(getRefreshedStatus('status-1')).toBeNull()
    expect(mockRefresh).not.toHaveBeenCalled()
    expect(onSettled).not.toHaveBeenCalled()
  })
})
