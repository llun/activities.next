/**
 * @vitest-environment jsdom
 */
import fetchMock from 'jest-fetch-mock'

import { installFakeBroadcastChannel } from '@/lib/testing/fakeBroadcastChannel'

import { type PreferencesInput, updatePreferences } from './accountPreferences'
import {
  announcePostingDefaultsChanged,
  onPostingDefaultsChanged
} from './postingDefaultsEvents'

describe('posting defaults events', () => {
  let stop = () => {}
  const listener = vi.fn()

  beforeEach(() => {
    listener.mockClear()
    fetchMock.resetMocks()
  })

  afterEach(() => {
    stop()
    vi.unstubAllGlobals()
  })

  it.each([
    ['with BroadcastChannel', () => installFakeBroadcastChannel()],
    [
      'without BroadcastChannel',
      () => vi.stubGlobal('BroadcastChannel', undefined)
    ]
  ])('tells a listener once, until it leaves, %s', (_, install) => {
    install()
    stop = onPostingDefaultsChanged(listener)

    announcePostingDefaultsChanged()
    expect(listener).toHaveBeenCalledTimes(1)

    stop()
    announcePostingDefaultsChanged()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  // The two writes are separate: posting defaults, then reading preferences.
  it.each([
    ['both are saved', [200, 200], 1],
    ['only the posting defaults are saved', [200, 500], 1],
    ['nothing is saved', [500], 0]
  ])('when %s', async (_, statuses, calls) => {
    installFakeBroadcastChannel()
    stop = onPostingDefaultsChanged(listener)
    for (const status of statuses) fetchMock.mockResponseOnce('{}', { status })

    await updatePreferences({} as PreferencesInput)

    expect(listener).toHaveBeenCalledTimes(calls)
  })
})
