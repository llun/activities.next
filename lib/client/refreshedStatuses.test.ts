/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'

import { StatusNote, StatusType } from '@/lib/types/domain/status'

import {
  getRefreshedStatus,
  publishRefreshedStatus,
  resetRefreshedStatusesForTesting,
  subscribeRefreshedStatus,
  useRefreshedStatus
} from './refreshedStatuses'

const makeStatus = (id: string, text = 'body'): StatusNote => ({
  id,
  url: `https://llun.test/@alice/${id}`,
  actorId: 'https://llun.test/users/alice',
  actor: null,
  type: StatusType.enum.Note,
  text,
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

describe('refreshedStatuses', () => {
  beforeEach(() => {
    resetRefreshedStatusesForTesting()
  })

  it('returns null until a status is published', () => {
    expect(getRefreshedStatus('status-1')).toBeNull()
  })

  it('publishes a status keyed by its id', () => {
    const status = makeStatus('status-1', 'finished')
    publishRefreshedStatus(status)

    expect(getRefreshedStatus('status-1')).toBe(status)
    expect(getRefreshedStatus('status-2')).toBeNull()
  })

  it('notifies only the listeners of the published status', () => {
    const first = vi.fn()
    const second = vi.fn()
    const unsubscribeFirst = subscribeRefreshedStatus('status-1', first)
    subscribeRefreshedStatus('status-2', second)

    publishRefreshedStatus(makeStatus('status-1'))

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()

    unsubscribeFirst()
    publishRefreshedStatus(makeStatus('status-1'))
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('re-renders a hook when its status is published', () => {
    const { result } = renderHook(() => useRefreshedStatus('status-1'))
    expect(result.current).toBeNull()

    const status = makeStatus('status-1', 'finished')
    act(() => publishRefreshedStatus(status))

    expect(result.current).toBe(status)
  })

  it('leaves other statuses alone', () => {
    const { result } = renderHook(() => useRefreshedStatus('status-1'))

    act(() => publishRefreshedStatus(makeStatus('status-2')))

    expect(result.current).toBeNull()
  })

  it('does not resubscribe when rerendering with the same statusId', () => {
    const setSpy = vi.spyOn(Map.prototype, 'set')
    const deleteSpy = vi.spyOn(Map.prototype, 'delete')

    try {
      const { rerender } = renderHook(
        ({ id }: { id: string }) => useRefreshedStatus(id),
        { initialProps: { id: 'status-1' } }
      )
      expect(setSpy).toHaveBeenCalledWith('status-1', expect.any(Set))

      setSpy.mockClear()
      deleteSpy.mockClear()

      rerender({ id: 'status-1' })

      expect(deleteSpy).not.toHaveBeenCalledWith('status-1')
      expect(setSpy).not.toHaveBeenCalledWith('status-1', expect.anything())

      rerender({ id: 'status-2' })

      expect(deleteSpy).toHaveBeenCalledWith('status-1')
      expect(setSpy).toHaveBeenCalledWith('status-2', expect.any(Set))
    } finally {
      setSpy.mockRestore()
      deleteSpy.mockRestore()
    }
  })

  it('caps the store at 64 entries, dropping the oldest insertion', () => {
    for (let index = 0; index < 65; index += 1) {
      publishRefreshedStatus(makeStatus(`status-${index}`))
    }

    expect(getRefreshedStatus('status-0')).toBeNull()
    expect(getRefreshedStatus('status-1')).not.toBeNull()
    expect(getRefreshedStatus('status-64')).not.toBeNull()
  })

  it('keeps a subscribed oldest entry and drops the oldest unsubscribed one', () => {
    const unsubscribe = subscribeRefreshedStatus('status-0', vi.fn())
    publishRefreshedStatus(makeStatus('status-0'))
    for (let index = 1; index < 65; index += 1) {
      publishRefreshedStatus(makeStatus(`status-${index}`))
    }

    expect(getRefreshedStatus('status-0')).not.toBeNull()
    expect(getRefreshedStatus('status-1')).toBeNull()
    expect(getRefreshedStatus('status-64')).not.toBeNull()

    unsubscribe()
  })

  it('grows past the cap when every entry has a listener', () => {
    const unsubscribes: (() => void)[] = []
    for (let index = 0; index < 65; index += 1) {
      unsubscribes.push(subscribeRefreshedStatus(`status-${index}`, vi.fn()))
      publishRefreshedStatus(makeStatus(`status-${index}`))
    }

    expect(getRefreshedStatus('status-0')).not.toBeNull()
    expect(getRefreshedStatus('status-64')).not.toBeNull()

    for (const unsubscribe of unsubscribes) unsubscribe()
  })

  it('moves a re-published id to newest so the cap keeps it', () => {
    for (let index = 0; index < 64; index += 1) {
      publishRefreshedStatus(makeStatus(`status-${index}`))
    }
    publishRefreshedStatus(makeStatus('status-0', 'republished'))
    publishRefreshedStatus(makeStatus('status-64'))

    expect(getRefreshedStatus('status-0')).toMatchObject({
      text: 'republished'
    })
    expect(getRefreshedStatus('status-1')).toBeNull()
    expect(getRefreshedStatus('status-64')).not.toBeNull()
  })
})
