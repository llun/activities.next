// Work a page reload would interrupt or lose. The app shell reloads itself to
// switch to a new version (lib/components/offline/useAppShellSwitch.ts), and
// asks every hold first, so whatever keeps such work registers one here.
const holds = new Set<() => boolean>()

/**
 * Registers a check that answers whether a reload would interrupt something
 * right now. Returns the function that removes it.
 */
export const registerAppSwitchHold = (isBusy: () => boolean): (() => void) => {
  holds.add(isBusy)
  return () => {
    holds.delete(isBusy)
  }
}

/** Whether any registered check reports work in progress. One that throws counts as busy. */
export const isAppSwitchHeld = (): boolean =>
  Array.from(holds).some((isBusy) => {
    try {
      return isBusy()
    } catch {
      return true
    }
  })
