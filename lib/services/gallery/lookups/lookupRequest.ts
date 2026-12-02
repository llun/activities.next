import { getConfig } from '@/lib/config'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'
import packageJson from '@/package.json'

import {
  CircuitBreaker,
  Limiter,
  LookupRateLimitedError,
  parseRetryAfterMs
} from './rateLimit'

// What a failed lookup looked like, for logs and for the persisted `failed`
// status. None of them is retried by the caller: a job records the failure and
// returns, so a rate-limited free service is never hammered.
export type LookupErrorCode =
  'circuit-open' | 'rate-limited' | 'unavailable' | 'network' | 'http' | 'parse'

export class LookupError extends Error {
  code: LookupErrorCode
  // The provider's HTTP status, when the failure is an answer from it.
  statusCode?: number

  constructor(code: LookupErrorCode, message: string, statusCode?: number) {
    super(message)
    this.name = 'LookupError'
    this.code = code
    this.statusCode = statusCode
  }
}

export type LookupFetch = typeof safeRemoteFetch

export interface LookupProvider {
  name: string
  limiter: Limiter
  breaker: CircuitBreaker
  // Total timeout and its connect share, in milliseconds.
  timeoutMs: number
  connectTimeoutMs: number
  maxBodyBytes: number
}

export const getLookupHeaders = (): Record<string, string> => {
  const { host, languages } = getConfig()
  return {
    'User-Agent': `activities.next/${packageJson.version} (+https://${host})`,
    'Accept-Language': languages?.[0] ?? 'en',
    Accept: 'application/json'
  }
}

export type LookupResponse =
  // 200 with a JSON body.
  | { status: 'ok'; json: unknown }
  // An answer the caller declared as "nothing here" (`isEmptyAnswer`).
  | { status: 'empty' }

/**
 * Which non-200 answers mean "the provider has nothing for this request".
 * Each call names its own: no status is "empty" by default, because the same
 * code means different things per endpoint. A 404 from `species/match` is a
 * wrong or retired endpoint (a real no-match is a 200), and reading it as
 * "nothing found" would clear a threatened species' place.
 */
export type IsEmptyAnswer = (answer: {
  statusCode: number
  body: string
}) => boolean

/**
 * One request (GET or POST) against a lookup provider: circuit breaker, rate
 * limit, timeouts and body cap. Throws LookupError for every failure. A timeout, a 5xx and a 429
 * open the provider's circuit; another 4xx does not.
 *
 * Only a 200 is an answer. Anything else that `isEmptyAnswer` does not claim
 * (none by default) is an `http` failure, never "nothing found".
 *
 * Never forwards credentials: the headers are the fixed lookup headers plus
 * what the caller passes, and redirects to another host are refused.
 */
const lookupRequest = async ({
  provider,
  url,
  method,
  body,
  headers,
  fetch = safeRemoteFetch,
  isEmptyAnswer
}: {
  provider: LookupProvider
  url: string
  method: 'GET' | 'POST'
  body?: string
  headers?: Record<string, string>
  fetch?: LookupFetch
  isEmptyAnswer?: IsEmptyAnswer
}): Promise<LookupResponse> => {
  const circuitOpen = () =>
    new LookupError(
      'circuit-open',
      `${provider.name} is temporarily unavailable`
    )
  if (provider.breaker.isOpen()) throw circuitOpen()

  let response
  try {
    response = await provider.limiter(
      () =>
        fetch({
          url,
          method,
          headers: { ...getLookupHeaders(), ...headers },
          ...(body === undefined ? {} : { body }),
          allowCrossHostRedirects: false,
          reuseConnections: true,
          timeoutInMilliseconds: provider.timeoutMs,
          connectTimeoutInMilliseconds: provider.connectTimeoutMs,
          readTimeoutInMilliseconds:
            provider.timeoutMs - provider.connectTimeoutMs,
          maxBodyBytes: provider.maxBodyBytes
        }),
      {
        // Checked again once this call's turn comes: a call that opened the
        // circuit while this one queued must stop it going out too.
        beforeStart: () => {
          if (provider.breaker.isOpen()) throw circuitOpen()
        }
      }
    )
  } catch (error) {
    if (error instanceof LookupError) throw error
    if (error instanceof LookupRateLimitedError) {
      throw new LookupError('rate-limited', `${provider.name} rate limited`)
    }
    // An unsafe address, a refused redirect or an oversized body is a problem
    // with this request or endpoint, not evidence the provider is down.
    const code = (error as { code?: unknown } | undefined)?.code
    const isRequestProblem =
      typeof code === 'string' &&
      (code === 'ERR_UNSAFE_REMOTE_URL' ||
        code === 'ERR_CROSS_HOST_REDIRECT' ||
        code === 'ERR_RESPONSE_TOO_LARGE' ||
        code === 'ERR_TOO_MANY_REDIRECTS')
    if (!isRequestProblem) provider.breaker.open()
    throw new LookupError(
      'network',
      `${provider.name} request failed: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
  }

  const { statusCode } = response
  if (statusCode === 429 || statusCode >= 500) {
    provider.breaker.open(parseRetryAfterMs(response.headers['retry-after']))
    throw new LookupError(
      'unavailable',
      `${provider.name} answered ${statusCode}`,
      statusCode
    )
  }
  if (isEmptyAnswer?.({ statusCode, body: response.body })) {
    return { status: 'empty' }
  }
  if (statusCode !== 200) {
    throw new LookupError(
      'http',
      `${provider.name} answered ${statusCode}`,
      statusCode
    )
  }

  try {
    return { status: 'ok', json: JSON.parse(response.body) }
  } catch {
    throw new LookupError('parse', `${provider.name} returned invalid JSON`)
  }
}

export const lookupGet = ({
  provider,
  url,
  fetch,
  isEmptyAnswer
}: {
  provider: LookupProvider
  url: string
  fetch?: LookupFetch
  isEmptyAnswer?: IsEmptyAnswer
}): Promise<LookupResponse> =>
  lookupRequest({ provider, url, method: 'GET', fetch, isEmptyAnswer })

/** A JSON POST with the same guarantees as `lookupGet`. */
export const lookupPost = ({
  provider,
  url,
  body,
  headers,
  fetch,
  isEmptyAnswer
}: {
  provider: LookupProvider
  url: string
  body: unknown
  headers?: Record<string, string>
  fetch?: LookupFetch
  isEmptyAnswer?: IsEmptyAnswer
}): Promise<LookupResponse> =>
  lookupRequest({
    provider,
    url,
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
    fetch,
    isEmptyAnswer
  })
