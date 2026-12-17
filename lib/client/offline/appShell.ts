// The service worker (public/sw.js) stages the offline app shell only on a
// device with a signed-in session. It cannot see that session until the home
// page records it, after the worker installed, so the page asks for the shell
// with this message. Must match STAGE_APP_SHELL_MESSAGE in public/sw.js.
export const STAGE_APP_SHELL_MESSAGE = 'activities:stage-app-shell'

// Asks the active service worker to stage the app shell if this device has
// none yet. Does nothing where there is no service worker (WKWebViews).
export const requestAppShellStaging = async (): Promise<void> => {
  try {
    // Keep the optional chain: WKWebViews have no serviceWorker, and the
    // production build removed a plain `!navigator.serviceWorker` guard.
    const registration = await navigator.serviceWorker?.ready
    registration?.active?.postMessage({ type: STAGE_APP_SHELL_MESSAGE })
  } catch {
    // The shell is staged again on the next home page visit.
  }
}
