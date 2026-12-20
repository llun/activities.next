import {
  LIVE_SESSION_TTL_MS,
  isSessionLive,
  markSessionLive,
  resetLiveSessionsForTests
} from './liveSessions'

describe('liveSessions', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetLiveSessionsForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
    resetLiveSessionsForTests()
  })

  it('knows a confirmed session until its time is up', () => {
    expect(isSessionLive('token')).toBe(false)
    markSessionLive('token')
    vi.advanceTimersByTime(LIVE_SESSION_TTL_MS - 1)
    expect(isSessionLive('token')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isSessionLive('token')).toBe(false)
  })

  it('drops the session confirmed longest ago when it is full', () => {
    for (let i = 0; i < 10_000; i += 1) markSessionLive(`token-${i}`)
    markSessionLive('token-0')
    markSessionLive('one-more')

    expect(isSessionLive('token-0')).toBe(true)
    expect(isSessionLive('token-1')).toBe(false)
    expect(isSessionLive('token-2')).toBe(true)
    expect(isSessionLive('one-more')).toBe(true)
  })

  it('is shared with a second copy of the module', async () => {
    markSessionLive('token')
    vi.resetModules()
    const copy = await import('./liveSessions')
    expect(copy.isSessionLive).not.toBe(isSessionLive)
    expect(copy.isSessionLive('token')).toBe(true)
  })
})
