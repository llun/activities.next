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
import { isRetryableBlueskyWriteError } from './postRecord'

const options = { lockPrefix: 'bluesky-like:', busy: 'Busy.' }

const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })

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

  it('answers 502 when the Bluesky server cannot be reached', () => {
    const reset = Object.assign(new Error('socket hang up'), {
      name: 'RemoteTransportError',
      code: 'ECONNRESET'
    })
    for (const error of [
      reset,
      timeout,
      Object.assign(new Error('aborted'), { name: 'AbortError' }),
      // As resolveHostWithDeadline throws it.
      ...['ENOTFOUND', 'EAI_AGAIN'].map((code) =>
        Object.assign(new Error('Unable to resolve remote host'), { code })
      ),
      // As the OAuth client wraps it, for a request and while it restores a
      // session.
      new Error('Connection error', { cause: reset }),
      new Error('Failed to resolve', {
        cause: new Error('Connection error', { cause: timeout })
      })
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
    for (const error of [
      new Error('boom'),
      // got's own timeout, as safeImageFetch throws it for a photo in our
      // storage.
      Object.assign(new Error('timed out', { cause: timeout }), {
        name: 'TimeoutError',
        options: {}
      }),
      // The database's host, looked up by Node.
      Object.assign(new Error('getaddrinfo ENOTFOUND db'), {
        code: 'ENOTFOUND',
        syscall: 'getaddrinfo'
      }),
      new SafeRemoteFetchError('Unsafe address', 'ERR_UNSAFE_REMOTE_URL'),
      new Error('Connection error', {
        cause: new SafeRemoteFetchError(
          'Unsafe address',
          'ERR_UNSAFE_REMOTE_URL'
        )
      }),
      new BlueskyUnexpectedAnswerError('com.atproto.repo.createRecord')
    ]) {
      expect(blueskyActionFailure(error, options)).toBeNull()
      expect(blueskyFollowFailure(error)).toBeNull()
    }
    expect(
      blueskyActionFailure(
        new BlueskyLockTimeoutError('bluesky-app-password-refresh:did'),
        options
      )
    ).toBeNull()
  })
})

describe('isRetryableBlueskyWriteError', () => {
  it.each([
    ['RemoteTransportError', true],
    ['AbortError', true],
    ['TimeoutError', true],
    ['Error', false]
  ])('answers for a %s: %s', (name, expected) => {
    expect(
      isRetryableBlueskyWriteError(Object.assign(new Error('x'), { name }))
    ).toBe(expected)
  })

  it('never retries a refused address or an error the OAuth client wrapped', () => {
    for (const error of [
      new SafeRemoteFetchError('Unsafe address', 'ERR_UNSAFE_REMOTE_URL'),
      new Error('Connection error', {
        cause: Object.assign(new Error('x'), { name: 'RemoteTransportError' })
      })
    ]) {
      expect(isRetryableBlueskyWriteError(error)).toBe(false)
    }
  })
})
