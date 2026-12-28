/**
 * @vitest-environment jsdom
 */
import { createDeferred } from '@/lib/testing/deferred'

import { ApiRequestError } from './http'
import { getUnreadNotificationsCount } from './notifications'
import {
  NOTIFICATION_RECEIVED_MESSAGE,
  UNREAD_COUNT_INTERVAL_MS,
  UNREAD_COUNT_MAX_INTERVAL_MS,
  UNREAD_COUNT_TIMEOUT_MS,
  startUnreadCountPoller
} from './unreadCountPoller'

vi.mock('./notifications', () => ({ getUnreadNotificationsCount: vi.fn() }))

let restoreConnection: () => void = () => {}
const stopWaitingForConnection = vi.fn()
vi.mock('./connection', () => ({
  onConnectionRestored: (listener: () => void) => {
    restoreConnection = listener
    return stopWaitingForConnection
  }
}))

const mockGetCount = vi.mocked(getUnreadNotificationsCount)
const actorId = 'https://llun.test/users/alice'

let visibility: DocumentVisibilityState = 'visible'
const setVisibility = (state: DocumentVisibilityState) => {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange'))
}

const worker = new EventTarget()
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const settle = () => advance(0)

describe('startUnreadCountPoller', () => {
  const onCount = vi.fn()
  let stop: () => void

  const start = () => {
    stop = startUnreadCountPoller({ actorId, onCount })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mockGetCount.mockReset()
    mockGetCount.mockResolvedValue(3)
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visibility
    )
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: worker
    })
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })

  it('asks for the profile shown every minute while the tab is visible', async () => {
    start()
    await advance(UNREAD_COUNT_INTERVAL_MS - 1)
    expect(mockGetCount).not.toHaveBeenCalled()

    await advance(1)
    expect(mockGetCount).toHaveBeenCalledExactlyOnceWith({
      expectedActorId: actorId,
      signal: expect.any(AbortSignal)
    })
    expect(onCount).toHaveBeenLastCalledWith(3)

    await advance(UNREAD_COUNT_INTERVAL_MS)
    expect(mockGetCount).toHaveBeenCalledTimes(2)
  })

  it('asks for nothing while hidden and at once when visible again', async () => {
    start()
    setVisibility('hidden')
    await advance(UNREAD_COUNT_INTERVAL_MS * 10)
    restoreConnection()
    expect(mockGetCount).not.toHaveBeenCalled()

    setVisibility('visible')
    await settle()
    expect(mockGetCount).toHaveBeenCalledTimes(1)
    // The one timer starts again from here.
    await advance(UNREAD_COUNT_INTERVAL_MS)
    expect(mockGetCount).toHaveBeenCalledTimes(2)
  })

  it('starts no timer in a tab opened in the background', async () => {
    visibility = 'hidden'
    start()
    await advance(UNREAD_COUNT_INTERVAL_MS * 2)
    expect(mockGetCount).not.toHaveBeenCalled()
  })

  it('asks at once when the connection comes back and when a push arrives', async () => {
    start()
    restoreConnection()
    await settle()
    expect(mockGetCount).toHaveBeenCalledTimes(1)

    worker.dispatchEvent(
      new MessageEvent('message', {
        data: { type: NOTIFICATION_RECEIVED_MESSAGE }
      })
    )
    worker.dispatchEvent(
      new MessageEvent('message', { data: { type: 'other' } })
    )
    await settle()
    expect(mockGetCount).toHaveBeenCalledTimes(2)
  })

  it('never has two requests on the way', async () => {
    const first = createDeferred<number>()
    mockGetCount.mockReturnValueOnce(first.promise)
    start()
    await advance(UNREAD_COUNT_INTERVAL_MS)

    restoreConnection()
    setVisibility('visible')
    await settle()
    expect(mockGetCount).toHaveBeenCalledTimes(1)

    first.resolve(5)
    await settle()
    expect(onCount).toHaveBeenCalledExactlyOnceWith(5)
  })

  it('drops the request on its way when the tab is hidden', async () => {
    const first = createDeferred<number>()
    mockGetCount.mockReturnValueOnce(first.promise)
    start()
    await advance(UNREAD_COUNT_INTERVAL_MS)

    setVisibility('hidden')
    expect(mockGetCount.mock.calls[0][0].signal?.aborted).toBe(true)
    first.resolve(9)
    await advance(UNREAD_COUNT_INTERVAL_MS * 2)

    expect(onCount).not.toHaveBeenCalled()
    expect(mockGetCount).toHaveBeenCalledTimes(1)
  })

  it('gives up on a request that hangs and tries again later', async () => {
    mockGetCount.mockImplementationOnce(
      ({ signal }) =>
        new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason))
        )
    )
    start()
    await advance(UNREAD_COUNT_INTERVAL_MS + UNREAD_COUNT_TIMEOUT_MS)
    await advance(UNREAD_COUNT_INTERVAL_MS)

    expect(mockGetCount).toHaveBeenCalledTimes(2)
    expect(onCount).toHaveBeenCalledTimes(1)
  })

  it('waits longer after each failure in a row, up to a limit, until one works', async () => {
    mockGetCount.mockRejectedValue(new TypeError('Failed to fetch'))
    start()
    const waits: number[] = []
    let last = Date.now()
    mockGetCount.mockImplementation(async () => {
      waits.push(Date.now() - last)
      last = Date.now()
      throw new TypeError('Failed to fetch')
    })
    await advance(UNREAD_COUNT_MAX_INTERVAL_MS * 4)

    const minutes = waits.map((wait) => wait / UNREAD_COUNT_INTERVAL_MS)
    expect(minutes.slice(0, 7)).toEqual([1, 1, 2, 4, 8, 15, 15])
    expect(onCount).not.toHaveBeenCalled()

    mockGetCount.mockReset()
    mockGetCount.mockResolvedValue(1)
    restoreConnection()
    await advance(UNREAD_COUNT_INTERVAL_MS)
    expect(mockGetCount).toHaveBeenCalledTimes(2)
  })

  it.each([401, 403, 409])(
    'stops asking after a %s until the tab is opened again',
    async (status) => {
      mockGetCount.mockRejectedValueOnce(new ApiRequestError('No', status))
      start()
      await advance(UNREAD_COUNT_INTERVAL_MS * 20)
      expect(mockGetCount).toHaveBeenCalledTimes(1)
      expect(onCount).not.toHaveBeenCalled()

      setVisibility('hidden')
      setVisibility('visible')
      await settle()
      expect(onCount).toHaveBeenCalledExactlyOnceWith(3)
    }
  )

  it('leaves nothing behind when stopped', async () => {
    start()
    stop()
    setVisibility('visible')
    worker.dispatchEvent(
      new MessageEvent('message', {
        data: { type: NOTIFICATION_RECEIVED_MESSAGE }
      })
    )
    await advance(UNREAD_COUNT_INTERVAL_MS * 2)

    expect(mockGetCount).not.toHaveBeenCalled()
    expect(stopWaitingForConnection).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('works in a browser without service workers', async () => {
    Reflect.deleteProperty(navigator, 'serviceWorker')
    start()
    await advance(UNREAD_COUNT_INTERVAL_MS)
    expect(onCount).toHaveBeenCalledWith(3)
  })
})
