// The author's posting defaults (Settings → Posting & reading) were just saved:
// a composer that stays mounted, in this tab or another one, must read them
// again. A BroadcastChannel reaches every other channel of its name, this tab's
// included, so the window event is only for browsers without one.

const NAME = 'activities-posting-defaults'

const openChannel = (): BroadcastChannel | null => {
  try {
    return new BroadcastChannel(NAME)
  } catch {
    return null
  }
}

export const announcePostingDefaultsChanged = () => {
  if (typeof window === 'undefined') return
  const channel = openChannel()
  if (!channel) {
    window.dispatchEvent(new Event(NAME))
    return
  }
  channel.postMessage(null)
  channel.close()
}

/** Calls `listener` after each save; returns the unsubscribe. */
export const onPostingDefaultsChanged = (listener: () => void) => {
  const channel = openChannel()
  if (channel) channel.onmessage = () => listener()
  window.addEventListener(NAME, listener)
  return () => {
    channel?.close()
    window.removeEventListener(NAME, listener)
  }
}
