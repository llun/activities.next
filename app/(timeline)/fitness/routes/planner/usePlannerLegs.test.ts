/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react'

import {
  SnapEntry,
  getSnapKey
} from '@/app/(timeline)/fitness/routes/planner/plannerLegs'
import type { PlannerRoute } from '@/app/(timeline)/fitness/routes/planner/plannerState'
import { usePlannerLegs } from '@/app/(timeline)/fitness/routes/planner/usePlannerLegs'
import { getFitnessRouteDirections, isNoRouteError } from '@/lib/client'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import type {
  PlannedRouteLeg,
  PlannedRoutePoint
} from '@/lib/fitness/plannedRoute/types'
import { createDeferred } from '@/lib/testing/deferred'

vi.mock('@/lib/client', () => ({
  getFitnessRouteDirections: vi.fn(),
  isNoRouteError: vi.fn()
}))

const mockDirections = vi.mocked(getFitnessRouteDirections)
const mockIsNoRoute = vi.mocked(isNoRouteError)

class NoRoute extends Error {}

const wp = (n: number) => ({ lat: n / 100, lng: n / 100 })
const snappedLeg = (from: number, to: number): PlannedRouteLeg =>
  encodeLeg('snapped', [
    { ...wp(from), elevation: null },
    { lat: (from + to) / 200, lng: (from + to) / 200 + 0.001, elevation: null },
    { ...wp(to), elevation: null }
  ])

const route = (count: number): PlannerRoute => ({
  sport: 'ride',
  points: Array.from({ length: count }, (_, i) => wp(i)),
  legs: Array.from({ length: count - 1 }, () => ({ kind: 'snapped' }))
})

// Answers each request with one snapped leg per stretch it asked for.
const answerAll = () =>
  mockDirections.mockImplementation(async ({ points }) =>
    points.slice(1).map((_, index) => snappedLeg(index, index + 1))
  )

const flush = () => act(async () => {})

describe('usePlannerLegs', () => {
  beforeEach(() => {
    mockDirections.mockReset()
    mockIsNoRoute.mockReset()
    mockIsNoRoute.mockImplementation((error) => error instanceof NoRoute)
  })

  it('asks once for two new consecutive stretches', async () => {
    answerAll()
    const { result } = renderHook(() =>
      usePlannerLegs({ route: route(3), routingEnabled: true })
    )
    expect(result.current.isPending).toBe(true)

    await flush()

    expect(mockDirections).toHaveBeenCalledTimes(1)
    expect(mockDirections).toHaveBeenCalledWith({
      sport: 'ride',
      points: [wp(0), wp(1), wp(2)]
    })
    expect(result.current.resolved.map((leg) => leg.state)).toEqual([
      'ready',
      'ready'
    ])
    expect(result.current.isPending).toBe(false)
  })

  it('asks nothing twice while in flight or after returning to a cached stretch', async () => {
    const deferred = createDeferred<PlannedRouteLeg[]>()
    mockDirections.mockReturnValueOnce(deferred.promise)
    const two = route(2)
    const { rerender } = renderHook(
      ({ current }) => usePlannerLegs({ route: current, routingEnabled: true }),
      { initialProps: { current: two } }
    )
    // A re-render with the same route while the request is out.
    rerender({ current: { ...two } })
    expect(mockDirections).toHaveBeenCalledTimes(1)

    await act(async () => deferred.resolve([snappedLeg(0, 1)]))
    // Undo to nothing, then redo back to the cached stretch.
    rerender({ current: { sport: 'ride', points: [wp(0)], legs: [] } })
    rerender({ current: two })
    await flush()

    expect(mockDirections).toHaveBeenCalledTimes(1)
  })

  it('asks leg by leg after a run has no route, so only that stretch fails', async () => {
    mockDirections
      .mockRejectedValueOnce(new NoRoute())
      .mockResolvedValueOnce([snappedLeg(0, 1)])
      .mockRejectedValueOnce(new NoRoute())
    const { result } = renderHook(() =>
      usePlannerLegs({ route: route(3), routingEnabled: true })
    )

    await flush()

    expect(mockDirections.mock.calls.map(([input]) => input.points)).toEqual([
      [wp(0), wp(1), wp(2)],
      [wp(0), wp(1)],
      [wp(1), wp(2)]
    ])
    expect(result.current.resolved.map((leg) => leg.state)).toEqual([
      'ready',
      'failed'
    ])
    expect(result.current.failedCount).toBe(1)
  })

  it('fails every stretch of the run as unavailable on any other error', async () => {
    mockDirections.mockRejectedValueOnce(new Error('Service down'))
    const { result } = renderHook(() =>
      usePlannerLegs({ route: route(3), routingEnabled: true })
    )

    await flush()

    expect(mockDirections).toHaveBeenCalledTimes(1)
    expect(result.current.failedCount).toBe(2)
    // The failed stretches are drawn straight between their points.
    expect(result.current.resolved[0].points).toEqual([
      { ...wp(0), elevation: null },
      { ...wp(1), elevation: null }
    ])
  })

  it('asks again for failed stretches on retry', async () => {
    mockDirections.mockRejectedValueOnce(new Error('Service down'))
    const { result } = renderHook(() =>
      usePlannerLegs({ route: route(2), routingEnabled: true })
    )
    await flush()
    expect(result.current.failedCount).toBe(1)

    answerAll()
    act(() => result.current.retryFailed())
    await flush()

    expect(mockDirections).toHaveBeenCalledTimes(2)
    expect(result.current.failedCount).toBe(0)
  })

  it('asks again on retry only for the stretches that failed', async () => {
    mockDirections
      .mockRejectedValueOnce(new NoRoute())
      .mockResolvedValueOnce([snappedLeg(0, 1)])
      .mockRejectedValueOnce(new NoRoute())
    const { result } = renderHook(() =>
      usePlannerLegs({ route: route(3), routingEnabled: true })
    )
    await flush()
    expect(result.current.resolved.map((leg) => leg.state)).toEqual([
      'ready',
      'failed'
    ])
    mockDirections.mockClear()

    answerAll()
    act(() => result.current.retryFailed())
    await flush()

    expect(mockDirections.mock.calls.map(([input]) => input.points)).toEqual([
      [wp(1), wp(2)]
    ])
    expect(result.current.failedCount).toBe(0)
  })

  it('asks nothing when routing is off but still resolves cached stretches', () => {
    const two = route(3)
    const points: PlannedRoutePoint[] = [
      { ...wp(0), elevation: 4 },
      { ...wp(1), elevation: 5 }
    ]
    const snaps = new Map<string, SnapEntry>([
      [getSnapKey('ride', wp(0), wp(1)), { status: 'ready', points }]
    ])
    const { result } = renderHook(() =>
      usePlannerLegs({
        route: two,
        routingEnabled: false,
        initial: { snaps, files: new Map() }
      })
    )

    expect(mockDirections).not.toHaveBeenCalled()
    expect(result.current.resolved.map((leg) => leg.state)).toEqual([
      'ready',
      'pending'
    ])
    expect(result.current.resolved[0].points).toBe(points)
  })

  it('resolves stored stretches and files without asking', () => {
    const { result } = renderHook(() =>
      usePlannerLegs({
        route: {
          sport: 'ride',
          points: [wp(0), wp(1), wp(2)],
          legs: [
            { kind: 'snapped' },
            { kind: 'file', id: 'f', reversed: false }
          ]
        },
        routingEnabled: true
      })
    )
    const points: PlannedRoutePoint[] = [
      { ...wp(1), elevation: null },
      { ...wp(2), elevation: null }
    ]

    act(() => {
      result.current.setSnap(getSnapKey('ride', wp(0), wp(1)), points)
      result.current.addFile('f', points)
    })

    expect(result.current.resolved.map((leg) => leg.state)).toEqual([
      'ready',
      'file'
    ])
  })

  it('writes nothing after unmount', async () => {
    const deferred = createDeferred<PlannedRouteLeg[]>()
    mockDirections.mockReturnValueOnce(deferred.promise)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result, unmount } = renderHook(() =>
      usePlannerLegs({ route: route(2), routingEnabled: true })
    )
    const before = result.current

    unmount()
    await act(async () => deferred.resolve([snappedLeg(0, 1)]))

    expect(result.current).toBe(before)
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })
})
