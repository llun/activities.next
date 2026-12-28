/**
 * @vitest-environment jsdom
 */
import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  APP_SHELL_STAGED_MESSAGE,
  SHELL_CACHE_PREFIX,
  STAGE_APP_SHELL_MESSAGE,
  isNewerAppShellStaged,
  requestAppShellStaging
} from '@/lib/client/offline/appShell'

describe('requestAppShellStaging', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('posts the stage message to the active service worker', async () => {
    const postMessage = vi.fn()
    vi.stubGlobal('navigator', {
      serviceWorker: { ready: Promise.resolve({ active: { postMessage } }) }
    })

    await requestAppShellStaging()

    expect(postMessage).toHaveBeenCalledWith({
      type: STAGE_APP_SHELL_MESSAGE
    })
  })

  it('asks for the current version over the one the device has', async () => {
    const postMessage = vi.fn()
    vi.stubGlobal('navigator', {
      serviceWorker: { ready: Promise.resolve({ active: { postMessage } }) }
    })

    await requestAppShellStaging({ refresh: true })

    expect(postMessage).toHaveBeenCalledWith({
      type: STAGE_APP_SHELL_MESSAGE,
      refresh: true
    })
  })

  it('does nothing where there is no service worker', async () => {
    vi.stubGlobal('navigator', {})
    await expect(requestAppShellStaging()).resolves.toBeUndefined()
  })

  it('uses the names the worker uses', () => {
    const sw = fs.readFileSync(
      path.join(process.cwd(), 'public/sw.js'),
      'utf-8'
    )
    expect(sw).toContain(
      `const STAGE_APP_SHELL_MESSAGE = '${STAGE_APP_SHELL_MESSAGE}'`
    )
    expect(sw).toContain(
      `const APP_SHELL_STAGED_MESSAGE = '${APP_SHELL_STAGED_MESSAGE}'`
    )
    expect(sw).toContain(`const SHELL_CACHE_PREFIX = '${SHELL_CACHE_PREFIX}'`)
  })
})

describe('isNewerAppShellStaged', () => {
  const shell = (...files: string[]) =>
    `<!doctype html><html><head><link rel="stylesheet" href="/_next/static/css/app.css">${files
      .map((file) => `<script src="/_next/static/chunks/${file}"></script>`)
      .join('')}<script src="/other.js"></script></head><body></body></html>`

  const stubCaches = (shells: Record<string, string>) =>
    vi.stubGlobal('caches', {
      keys: async () => ['activities-media-v1', ...Object.keys(shells)],
      match: async (url: string, { cacheName }: { cacheName: string }) =>
        url === '/app' && shells[cacheName] !== undefined
          ? new Response(shells[cacheName])
          : undefined
    })

  beforeEach(() => {
    document.head.innerHTML = new DOMParser().parseFromString(
      shell('main-a.js', 'app-a.js'),
      'text/html'
    ).head.innerHTML
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.head.innerHTML = ''
  })

  it('is true for a shell of another build', async () => {
    stubCaches({ 'activities-shell-b': shell('main-a.js', 'app-b.js') })
    await expect(isNewerAppShellStaged()).resolves.toBe(true)
  })

  it('is false for the build this page runs, whatever it loaded since', async () => {
    const lazy = document.createElement('script')
    lazy.setAttribute('src', '/_next/static/chunks/lazy.js')
    document.head.appendChild(lazy)
    stubCaches({ 'activities-shell-a': shell('app-a.js', 'main-a.js') })

    await expect(isNewerAppShellStaged()).resolves.toBe(false)
  })

  it('is false while the new shell is still being staged', async () => {
    stubCaches({
      'activities-shell-a': shell('main-a.js', 'app-a.js'),
      'activities-shell-b': shell('main-a.js', 'app-b.js')
    })
    await expect(isNewerAppShellStaged()).resolves.toBe(false)
  })

  it('looks past a shell cache that holds no page', async () => {
    const shells: Record<string, string> = {
      'activities-shell-b': shell('main-a.js', 'app-b.js')
    }
    stubCaches(shells)
    const { match } = caches
    vi.stubGlobal('caches', {
      keys: async () => ['activities-shell-a', 'activities-shell-b'],
      match
    })
    await expect(isNewerAppShellStaged()).resolves.toBe(true)
  })

  it('is false with no shell, an empty one, or no Cache Storage', async () => {
    stubCaches({})
    await expect(isNewerAppShellStaged()).resolves.toBe(false)
    stubCaches({ 'activities-shell-b': '' })
    await expect(isNewerAppShellStaged()).resolves.toBe(false)
    vi.stubGlobal('caches', undefined)
    await expect(isNewerAppShellStaged()).resolves.toBe(false)
  })
})
