import { afterEach, describe, expect, it, vi } from 'vitest'

// zod's config can outlive vi.resetModules (an external dependency stays
// cached), so each case clears it before loading a fresh zodConfig.
const loadJitless = async () => {
  vi.resetModules()
  const { z } = await import('zod')
  z.config({ jitless: false })
  await import('@/lib/client/zodConfig')
  return Boolean(z.config().jitless)
}

describe('zodConfig', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('keeps compiled parsers in server processes', async () => {
    expect(await loadJitless()).toBe(false)
  })

  it('turns jitless on in a page', async () => {
    vi.stubGlobal('window', {})
    expect(await loadJitless()).toBe(true)
  })

  it('turns jitless on in a worker, which has no window', async () => {
    vi.stubGlobal('WorkerGlobalScope', class {})
    expect(await loadJitless()).toBe(true)
  })
})
