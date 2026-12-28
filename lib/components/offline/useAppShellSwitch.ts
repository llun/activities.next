import { useEffect } from 'react'

import {
  APP_SHELL_STAGED_MESSAGE,
  isNewerAppShellStaged,
  requestAppShellStaging
} from '@/lib/client/offline/appShell'
import { isAppSwitchHeld } from '@/lib/client/offline/appSwitchHold'
import { SHARE_PARAM } from '@/lib/client/share-target/useShareTargetIntake'
import { NEW_POST_QUERY_PARAM } from '@/lib/components/new-post/newPostShortcut'

export const APP_SWITCH_KEY = 'activities_app_switch_at'
/** How long after the app is opened it may still switch by itself. */
export const APP_SWITCH_OPENING_MS = 10_000
/** Coming back after this long counts as opening the app again. */
export const APP_SWITCH_AWAY_MS = 30 * 60 * 1000
const SWITCH_AGAIN_AFTER_MS = 10 * 60 * 1000
const RETRY_MS = 500

// Anything the reader does ends the opening. In the capture phase, so a handler
// that stops the event does not hide it.
const INTERACTION_EVENTS = [
  'pointerdown',
  'touchstart',
  'keydown',
  'wheel',
  'input',
  'paste',
  'drop'
]

const IN_USE_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  'input:focus',
  'textarea:focus',
  '[contenteditable="true"]:focus'
].join(',')

const isHome = () => ['/', '/app'].includes(window.location.pathname)

// Opened for a task (a share, the New post shortcut), not to read Home. Both
// leave the address once taken, so this is read when the app opens.
const isOpenedForTask = () => {
  const params = new URLSearchParams(window.location.search)
  return params.has(SHARE_PARAM) || params.has(NEW_POST_QUERY_PARAM)
}

// At most one switch in ten minutes, so a shell that keeps looking new can
// never reload for ever. Without storage there is no such guard: no switch.
const claimSwitch = () => {
  try {
    const last = Number(sessionStorage.getItem(APP_SWITCH_KEY))
    if (last && Math.abs(Date.now() - last) < SWITCH_AGAIN_AFTER_MS) {
      return false
    }
    sessionStorage.setItem(APP_SWITCH_KEY, String(Date.now()))
    return true
  } catch {
    return false
  }
}

/**
 * Moves the app shell to a new version by itself. The worker opens the app from
 * the copy of the previous launch and fetches the current one behind it, so an
 * update would otherwise show one launch late. The switch is a reload, taken
 * only while the app has just been opened and nobody has touched it, and never
 * over something being written, uploaded or sent (`registerAppSwitchHold`).
 * A missed chance waits for the next opening.
 */
export const useAppShellSwitch = () => {
  useEffect(() => {
    // Keep the optional chain (see requestAppShellStaging).
    const worker = navigator.serviceWorker
    if (!worker?.addEventListener) return

    let openUntil = 0
    let hiddenAt: number | null = null
    let retry: ReturnType<typeof setInterval> | undefined

    const endOpening = () => {
      openUntil = 0
      clearInterval(retry)
      retry = undefined
    }

    const trySwitch = () => {
      if (Date.now() >= openUntil) {
        endOpening()
        return
      }
      if (
        document.visibilityState !== 'visible' ||
        navigator.onLine === false ||
        !isHome() ||
        document.querySelector(IN_USE_SELECTOR) ||
        isAppSwitchHeld()
      ) {
        return
      }
      endOpening()
      if (claimSwitch()) window.location.reload()
    }

    const check = async () => {
      if (Date.now() >= openUntil || !(await isNewerAppShellStaged())) return
      trySwitch()
      // Queued posts may be going out: look again until the opening ends.
      if (openUntil && !retry) retry = setInterval(trySwitch, RETRY_MS)
    }

    const startOpening = () => {
      openUntil = Date.now() + APP_SWITCH_OPENING_MS
      void check()
    }

    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === APP_SHELL_STAGED_MESSAGE) void check()
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now()
        endOpening()
        return
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt
      hiddenAt = null
      if (away < APP_SWITCH_AWAY_MS) return
      startOpening()
      void requestAppShellStaging({ refresh: true })
    }

    worker.addEventListener('message', onMessage)
    document.addEventListener('visibilitychange', onVisibilityChange)
    for (const type of INTERACTION_EVENTS) {
      window.addEventListener(type, endOpening, {
        capture: true,
        passive: true
      })
    }
    if (!isOpenedForTask()) startOpening()

    return () => {
      endOpening()
      worker.removeEventListener('message', onMessage)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      for (const type of INTERACTION_EVENTS) {
        window.removeEventListener(type, endOpening, { capture: true })
      }
    }
  }, [])
}
