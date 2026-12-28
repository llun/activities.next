/**
 * Remembers what of the offline cache is to be emptied until that has worked, so
 * that posts a failed sign-out clear left behind never reach the next person on
 * the device. Kept outside IndexedDB, because that is the store that failed
 * (as `lib/client/drafts/pendingPurgeMarker.ts` is). `openDb` honours it before
 * anything reads or writes the cache.
 */
const STORAGE_KEYS = {
  posts: 'activities-offline-pending-clear',
  media: 'activities-offline-pending-media-clear'
} as const
type Cache = keyof typeof STORAGE_KEYS

/** The clear that is still to be done, or null. */
export const readPendingClear = (cache: Cache): string | null => {
  try {
    return window.localStorage.getItem(STORAGE_KEYS[cache])
  } catch {
    return null
  }
}

/** Records a clear before it starts, and names it for `settleClear`. */
export const markClearPending = (cache: Cache): string => {
  // Not `crypto.randomUUID`, which a page opened over plain HTTP does not have.
  const clear = `${Date.now()}-${Math.random()}`
  try {
    window.localStorage.setItem(STORAGE_KEYS[cache], clear)
  } catch {
    // Without localStorage the clear cannot be remembered; it is still tried.
  }
  return clear
}

/** `clear` is done. One asked for since then, in another tab, stays pending. */
export const settleClear = (cache: Cache, clear: string): void => {
  try {
    if (readPendingClear(cache) === clear) {
      window.localStorage.removeItem(STORAGE_KEYS[cache])
    }
  } catch {
    // Stays pending: clearing twice does no harm.
  }
}
