import { describe, expect, it, vi } from 'vitest'

import { isAppSwitchHeld, registerAppSwitchHold } from './appSwitchHold'

describe('appSwitchHold', () => {
  it('is held while any registered check is busy, until it is removed', () => {
    let busy = false
    const releaseIdle = registerAppSwitchHold(() => false)
    const release = registerAppSwitchHold(() => busy)

    expect(isAppSwitchHeld()).toBe(false)
    busy = true
    expect(isAppSwitchHeld()).toBe(true)
    release()
    expect(isAppSwitchHeld()).toBe(false)
    releaseIdle()
  })

  it('counts a check that throws as busy', () => {
    const release = registerAppSwitchHold(
      vi.fn(() => {
        throw new Error('composer is gone')
      })
    )

    expect(isAppSwitchHeld()).toBe(true)
    release()
  })
})
