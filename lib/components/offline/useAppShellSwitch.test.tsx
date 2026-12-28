/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from '@testing-library/react'

import {
  APP_SHELL_STAGED_MESSAGE,
  isNewerAppShellStaged,
  requestAppShellStaging
} from '@/lib/client/offline/appShell'
import { registerAppSwitchHold } from '@/lib/client/offline/appSwitchHold'

import {
  APP_SWITCH_AWAY_MS,
  APP_SWITCH_KEY,
  APP_SWITCH_OPENING_MS,
  resetAppShellSwitchForTesting,
  useAppShellSwitch
} from './useAppShellSwitch'

vi.mock('@/lib/client/offline/appShell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client/offline/appShell')>()),
  isNewerAppShellStaged: vi.fn(),
  requestAppShellStaging: vi.fn()
}))

const reload = vi.fn()
let worker: EventTarget
let visibility: DocumentVisibilityState
let online: boolean
let loadedAt: number

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

// Mounts the shell in the page as it is.
const mount = async () => {
  const view = renderHook(() => useAppShellSwitch())
  await advance(0)
  return view
}

// Opens the app: a page load of its own.
const open = async (address = '/app') => {
  cleanup()
  resetAppShellSwitchForTesting()
  loadedAt = Date.now()
  const { pathname, search } = new URL(address, 'https://llun.test')
  vi.stubGlobal('location', { pathname, search, reload })
  return mount()
}

// The worker finished staging the version the server runs now.
const stageNewVersion = async () => {
  vi.mocked(isNewerAppShellStaged).mockResolvedValue(true)
  worker.dispatchEvent(
    new MessageEvent('message', { data: { type: APP_SHELL_STAGED_MESSAGE } })
  )
  await advance(0)
}

const setVisibility = async (state: DocumentVisibilityState) => {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange'))
  await advance(0)
}

describe('useAppShellSwitch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    worker = new EventTarget()
    visibility = 'visible'
    online = true
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: worker
    })
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visibility
    )
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
    vi.mocked(isNewerAppShellStaged).mockReset().mockResolvedValue(false)
    vi.mocked(requestAppShellStaging).mockReset().mockResolvedValue(undefined)
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - loadedAt)
    reload.mockReset()
    sessionStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'serviceWorker')
    document.body.innerHTML = ''
  })

  it('switches once the new version is staged just after opening', async () => {
    await open()
    expect(reload).not.toHaveBeenCalled()

    await stageNewVersion()

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('switches when the new version was staged before the page was ready', async () => {
    vi.mocked(isNewerAppShellStaged).mockResolvedValue(true)
    await open('/')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('stays on the version it runs when that is the staged one', async () => {
    await open()
    worker.dispatchEvent(
      new MessageEvent('message', { data: { type: APP_SHELL_STAGED_MESSAGE } })
    )
    await advance(APP_SWITCH_OPENING_MS)
    expect(reload).not.toHaveBeenCalled()
  })

  it.each([
    'pointerdown',
    'click',
    'touchstart',
    'keydown',
    'wheel',
    'input',
    'paste',
    'drop'
  ])('never switches once the reader acted (%s)', async (type) => {
    await open()
    const button = document.body.appendChild(document.createElement('button'))
    button.addEventListener(type, (event) => event.stopPropagation())
    button.dispatchEvent(new Event(type, { bubbles: true }))

    await stageNewVersion()
    await advance(APP_SWITCH_OPENING_MS)

    expect(reload).not.toHaveBeenCalled()
  })

  it('never switches later than the opening', async () => {
    await open()
    await advance(APP_SWITCH_OPENING_MS)
    await stageNewVersion()
    expect(reload).not.toHaveBeenCalled()
  })

  it('waits while something is being written or sent, then switches', async () => {
    let busy = true
    const release = registerAppSwitchHold(() => busy)
    await open()
    await stageNewVersion()
    await advance(2_000)
    expect(reload).not.toHaveBeenCalled()

    busy = false
    await advance(1_000)
    expect(reload).toHaveBeenCalledTimes(1)
    release()
  })

  it('gives up on a hold that outlasts the opening', async () => {
    let busy = true
    const release = registerAppSwitchHold(() => busy)
    await open()
    await stageNewVersion()
    await advance(APP_SWITCH_OPENING_MS)
    busy = false
    await advance(APP_SWITCH_OPENING_MS)
    expect(reload).not.toHaveBeenCalled()
    release()
  })

  it('does not take coming back from a post for opening the app', async () => {
    const { unmount } = await open()
    window.dispatchEvent(new Event('pointerdown'))
    unmount()
    await advance(2_000)
    await mount()
    await stageNewVersion()
    await advance(APP_SWITCH_OPENING_MS)
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not take a shell first reached later through a link for one', async () => {
    const { unmount } = await open()
    unmount()
    resetAppShellSwitchForTesting()
    await advance(APP_SWITCH_OPENING_MS)
    await mount()
    await stageNewVersion()
    expect(reload).not.toHaveBeenCalled()
  })

  it.each([
    '/app?share=share-1',
    '/app?shareUnavailable=1',
    '/app?new-post',
    '/drafts'
  ])('does not switch when opened at %s', async (address) => {
    await open(address)
    await stageNewVersion()
    await advance(APP_SWITCH_OPENING_MS)
    expect(reload).not.toHaveBeenCalled()
  })

  it.each([
    ['an open dialog', '<div role="dialog"></div>'],
    ['an open menu', '<div role="menu"></div>'],
    ['a focused field', '<textarea></textarea>']
  ])('does not switch over %s', async (_name, html) => {
    await open()
    document.body.innerHTML = html
    document.querySelector('textarea')?.focus()
    await stageNewVersion()
    await advance(APP_SWITCH_OPENING_MS)
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not switch offline', async () => {
    online = false
    await open()
    await stageNewVersion()
    await advance(APP_SWITCH_OPENING_MS)
    expect(reload).not.toHaveBeenCalled()
  })

  it('switches at most once in ten minutes', async () => {
    await open()
    await stageNewVersion()
    await open()
    await advance(APP_SWITCH_OPENING_MS)
    expect(reload).toHaveBeenCalledTimes(1)

    await advance(10 * 60 * 1000)
    await open()
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('does not switch without the storage that stops a reload loop', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    await open()
    await stageNewVersion()
    expect(reload).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(0)
  })

  describe('coming back to an app left open', () => {
    const comeBackAfter = async (ms: number) => {
      await open()
      window.dispatchEvent(new Event('pointerdown'))
      await setVisibility('hidden')
      await advance(ms)
      await setVisibility('visible')
    }

    it('counts as opening it again after half an hour', async () => {
      await comeBackAfter(APP_SWITCH_AWAY_MS)
      expect(requestAppShellStaging).toHaveBeenCalledExactlyOnceWith({
        refresh: true
      })
      await stageNewVersion()
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('leaves a shorter absence alone', async () => {
      await comeBackAfter(APP_SWITCH_AWAY_MS - 1)
      await stageNewVersion()
      expect(requestAppShellStaging).not.toHaveBeenCalled()
      expect(reload).not.toHaveBeenCalled()
    })

    it('does not switch over a post left unfinished', async () => {
      const release = registerAppSwitchHold(() => true)
      await comeBackAfter(APP_SWITCH_AWAY_MS)
      await stageNewVersion()
      await advance(APP_SWITCH_OPENING_MS)
      expect(reload).not.toHaveBeenCalled()
      release()
    })
  })

  it('does not switch while hidden', async () => {
    await open()
    await setVisibility('hidden')
    await stageNewVersion()
    await advance(APP_SWITCH_OPENING_MS)
    expect(reload).not.toHaveBeenCalled()
  })

  it('does nothing in a web view without service workers', async () => {
    Reflect.deleteProperty(navigator, 'serviceWorker')
    await open()
    expect(isNewerAppShellStaged).not.toHaveBeenCalled()
  })

  it('stops with the page', async () => {
    const { unmount } = await open()
    unmount()
    await stageNewVersion()
    expect(reload).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(APP_SWITCH_KEY)).toBeNull()
  })
})
