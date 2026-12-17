import fs from 'fs'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  STAGE_APP_SHELL_MESSAGE,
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

  it('does nothing where there is no service worker', async () => {
    vi.stubGlobal('navigator', {})
    await expect(requestAppShellStaging()).resolves.toBeUndefined()
  })

  it('uses the message name the worker listens for', () => {
    const sw = fs.readFileSync(
      path.join(process.cwd(), 'public/sw.js'),
      'utf-8'
    )
    expect(sw).toContain(
      `const STAGE_APP_SHELL_MESSAGE = '${STAGE_APP_SHELL_MESSAGE}'`
    )
  })
})
