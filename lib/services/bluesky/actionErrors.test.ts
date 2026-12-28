import { SafeRemoteFetchError } from '@/lib/utils/safeRemoteFetch'

import { BlueskyActionError, blueskyActionFailure } from './actionErrors'
import {
  BlueskyRequestError,
  BlueskySessionChangedError,
  BlueskySessionEndedError,
  BlueskyUnexpectedAnswerError
} from './agent'
import { BlueskyLockTimeoutError } from './client'
import { blueskyFollowFailure } from './follow'

const options = { lockPrefix: 'bluesky-like:', busy: 'Busy.' }

describe('blueskyActionFailure', () => {
  it('maps the typed errors to route answers', () => {
    expect(
      blueskyActionFailure(new BlueskyActionError('Nope.', 404), options)
    ).toEqual({ status: 404, error: 'Nope.' })
    expect(
      blueskyActionFailure(
        new BlueskyLockTimeoutError('bluesky-like:a:b'),
        options
      )
    ).toEqual({ status: 409, error: 'Busy.' })
    expect(
      blueskyActionFailure(new BlueskySessionChangedError(), options)?.status
    ).toBe(409)
    expect(
      blueskyActionFailure(new BlueskySessionEndedError(), options)?.status
    ).toBe(422)
    expect(
      blueskyActionFailure(
        new BlueskyRequestError('com.atproto.repo.createRecord', 500),
        options
      )?.status
    ).toBe(502)
  })

  it('answers 502 when the Bluesky server gives no usable answer', () => {
    const reset = Object.assign(new Error('socket hang up'), {
      name: 'RemoteTransportError',
      code: 'ECONNRESET'
    })
    const timeout = Object.assign(new Error('timed out'), {
      name: 'TimeoutError'
    })
    for (const error of [
      reset,
      timeout,
      new SafeRemoteFetchError('Unable to resolve remote host', 'ENOTFOUND'),
      new BlueskyUnexpectedAnswerError('com.atproto.repo.createRecord')
    ]) {
      const failure = {
        status: 502,
        error: 'Bluesky did not answer. Please try again.'
      }
      expect(blueskyActionFailure(error, options)).toEqual(failure)
      expect(blueskyFollowFailure(error)).toEqual(failure)
    }
  })

  it('leaves other errors and other locks to the caller', () => {
    expect(blueskyActionFailure(new Error('boom'), options)).toBeNull()
    expect(
      blueskyActionFailure(
        new BlueskyLockTimeoutError('bluesky-app-password-refresh:did'),
        options
      )
    ).toBeNull()
  })
})
