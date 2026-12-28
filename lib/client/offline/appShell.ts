// The service worker (public/sw.js) stages the offline app shell only on a
// device with a signed-in session. It cannot see that session until the home
// page records it, after the worker installed, so the page asks for the shell
// with this message. Must match STAGE_APP_SHELL_MESSAGE in public/sw.js.
export const STAGE_APP_SHELL_MESSAGE = 'activities:stage-app-shell'

// What the worker posts to open pages once a shell is staged in full. Must match
// APP_SHELL_STAGED_MESSAGE in public/sw.js.
export const APP_SHELL_STAGED_MESSAGE = 'activities:app-shell-staged'

// Must match SHELL_CACHE_PREFIX in public/sw.js.
export const SHELL_CACHE_PREFIX = 'activities-shell-'

// Asks the active service worker to stage the app shell if this device has
// none yet, or with `refresh` to stage the current version over the one it
// has. Does nothing where there is no service worker (WKWebViews).
export const requestAppShellStaging = async ({
  refresh = false
}: { refresh?: boolean } = {}): Promise<void> => {
  try {
    // Keep the optional chain: WKWebViews have no serviceWorker, and the
    // production build removed a plain `!navigator.serviceWorker` guard.
    const registration = await navigator.serviceWorker?.ready
    registration?.active?.postMessage({
      type: STAGE_APP_SHELL_MESSAGE,
      ...(refresh ? { refresh } : null)
    })
  } catch {
    // The shell is staged again on the next home page visit.
  }
}

// The scripts and stylesheets a document loads itself. Their names carry a hash
// of their content, so another build of the shell names others.
const getBuildAssets = (page: Document): string[] =>
  Array.from(page.querySelectorAll('script[src], link[rel="stylesheet"][href]'))
    .map(
      (element) => element.getAttribute('src') ?? element.getAttribute('href')
    )
    .filter((url): url is string => Boolean(url?.includes('/_next/static/')))

/**
 * Whether the worker holds a complete app shell of another build than this
 * page, which was itself opened from a shell. False while a shell is being
 * staged: the worker deletes the old one last, so two exist until then.
 */
export const isNewerAppShellStaged = async (): Promise<boolean> => {
  try {
    const names = (await caches.keys()).filter((name) =>
      name.startsWith(SHELL_CACHE_PREFIX)
    )
    // Not `caches.open`, which would create a cache deleted since.
    const shells = (
      await Promise.all(
        names.map((cacheName) => caches.match('/app', { cacheName }))
      )
    ).filter((shell) => shell !== undefined)
    if (shells.length !== 1) return false
    const stagedPage = new DOMParser().parseFromString(
      await shells[0].text(),
      'text/html'
    )
    const running = new Set(getBuildAssets(document))
    return getBuildAssets(stagedPage).some((url) => !running.has(url))
  } catch {
    return false
  }
}
