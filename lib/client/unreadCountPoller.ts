// Keeps the unread notification count fresh while a page is open. No React; the
// signed-in shell loads it after mount (`UnreadCountProvider`), so it is not in
// any route's first-load JavaScript.
import { onConnectionRestored } from './connection'
import { ApiRequestError } from './http'
import { getUnreadNotificationsCount } from './notifications'

export const UNREAD_COUNT_INTERVAL_MS = 60_000
/** The longest wait after repeated failures. */
export const UNREAD_COUNT_MAX_INTERVAL_MS = 15 * 60_000
export const UNREAD_COUNT_TIMEOUT_MS = 15_000
/** Must match NOTIFICATION_RECEIVED_MESSAGE in public/sw.js. */
export const NOTIFICATION_RECEIVED_MESSAGE = 'activities:notification-received'

interface UnreadCountPollerParams {
  /** The profile the page shows: another one's count is refused, not shown. */
  actorId: string
  onCount: (count: number) => void
}

// Signed out, not allowed, or signed in as another profile in another tab: a
// timer cannot fix it. Coming back to the tab tries once more.
const isRefused = (error: unknown) =>
  error instanceof ApiRequestError && [401, 403, 409].includes(error.status)

const isVisible = () => document.visibilityState === 'visible'

/**
 * Asks for the count every minute while the tab is visible, and at once when
 * the tab becomes visible, the connection comes back or a push notification
 * arrives. One request at a time and none while the tab is hidden. Failures are
 * silent: the count shown stays, and from the second failure in a row each wait
 * is twice the last. Returns the function that stops it.
 */
export const startUnreadCountPoller = ({
  actorId,
  onCount
}: UnreadCountPollerParams): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | null = null
  let failures = 0

  const schedule = () => {
    clearTimeout(timer)
    if (!isVisible()) return
    timer = setTimeout(
      () => void refresh(),
      Math.min(
        UNREAD_COUNT_INTERVAL_MS * 2 ** Math.max(0, failures - 1),
        UNREAD_COUNT_MAX_INTERVAL_MS
      )
    )
  }

  const refresh = async () => {
    if (request || !isVisible()) return
    clearTimeout(timer)
    const current = new AbortController()
    request = current
    const timeout = setTimeout(() => current.abort(), UNREAD_COUNT_TIMEOUT_MS)
    let refused = false
    // Once `cancel` has dropped this request, its outcome counts for nothing.
    try {
      const count = await getUnreadNotificationsCount({
        expectedActorId: actorId,
        signal: current.signal
      })
      if (request !== current) return
      failures = 0
      onCount(count)
    } catch (error) {
      if (request !== current) return
      failures += 1
      refused = isRefused(error)
    } finally {
      clearTimeout(timeout)
      if (request === current) {
        request = null
        if (!refused) schedule()
      }
    }
  }

  const cancel = () => {
    clearTimeout(timer)
    request?.abort()
    request = null
  }

  const handleVisibilityChange = () => {
    if (isVisible()) void refresh()
    else cancel()
  }
  const handleWorkerMessage = (event: MessageEvent) => {
    if (event.data?.type === NOTIFICATION_RECEIVED_MESSAGE) void refresh()
  }

  document.addEventListener('visibilitychange', handleVisibilityChange)
  navigator.serviceWorker?.addEventListener('message', handleWorkerMessage)
  const stopWaitingForConnection = onConnectionRestored(() => void refresh())
  // The page came with a count, so the first request is a full wait away.
  schedule()

  return () => {
    cancel()
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    navigator.serviceWorker?.removeEventListener('message', handleWorkerMessage)
    stopWaitingForConnection()
  }
}
