import got, { Headers, Method, OptionsInit } from 'got'
import { Resolver, getServers } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { PassThrough, type Readable } from 'node:stream'

import { getHeaderValue } from '@/lib/utils/getHeaderValue'
import {
  isLoopbackAddress,
  isUnsafeAddress,
  normalizeHostname
} from '@/lib/utils/unsafeAddress'

export const DEFAULT_SAFE_REMOTE_FETCH_MAX_BODY_BYTES = 2 * 1024 * 1024
export const DEFAULT_SAFE_REMOTE_FETCH_MAX_REDIRECTS = 3
// How long a name may take to resolve when the caller gives no deadline.
export const DEFAULT_RESOLVE_HOST_TIMEOUT_MS = 5_000
// Once A has answered with addresses, how long AAAA gets.
export const RESOLVE_SECOND_FAMILY_GRACE_MS = 250
// The largest delay `setTimeout` and the resolver accept (2^31 - 1 ms).
const MAX_TIMER_MS = 2_147_483_647
// Opted-in requests' fixed lookups, kept per checked address set.
const SHARED_FIXED_DNS_LOOKUP_LIMIT = 256

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])
const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'cookie',
  'cookie2',
  'proxy-authorization',
  'signature',
  'signature-input',
  // An API key header (the Gemini embeddings provider): never to another host.
  'x-goog-api-key'
])
const BODY_REDIRECT_HEADERS = new Set([
  'content-digest',
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-type',
  'digest',
  'signature',
  'signature-input'
])
// A dynamic header callback re-signs each hop, so its own `Signature` and
// `Signature-Input` survive a 303 (the body headers they covered do not).
const DYNAMIC_BODY_REDIRECT_HEADERS = new Set(
  [...BODY_REDIRECT_HEADERS].filter(
    (header) => header !== 'signature' && header !== 'signature-input'
  )
)
const RETRY_DISABLED = { limit: 0 }

export type SafeRemoteFetchMethod = Method
export type SafeRemoteFetchHeaders = Headers
export type SafeRemoteFetchHeaderBuilderRequest = {
  body?: string
  method: SafeRemoteFetchMethod
  url: URL
}
export type SafeRemoteFetchHeaderBuilder = (
  request: SafeRemoteFetchHeaderBuilderRequest
) => SafeRemoteFetchHeaders
export type SafeRemoteFetchHeaderSource =
  SafeRemoteFetchHeaders | SafeRemoteFetchHeaderBuilder

export type ResolvedRemoteAddress = {
  address: string
  family: 4 | 6
}

export type SafeRemoteFetchTransportRequest = {
  body?: string
  /** Raw bytes to send instead of `body` (a binary upload). */
  bodyBytes?: Uint8Array
  connectTimeoutInMilliseconds: number
  headers: SafeRemoteFetchHeaders
  method: SafeRemoteFetchMethod
  readTimeoutInMilliseconds: number
  resolvedAddress: ResolvedRemoteAddress
  resolvedAddresses: ResolvedRemoteAddress[]
  /** See `SafeRemoteFetchOptions.reuseConnections`. */
  reuseConnections: boolean
  signal?: AbortSignal
  url: URL
}

export type SafeRemoteFetchTransportResponse = {
  body: Readable
  headers: Record<string, string | string[] | undefined>
  statusCode: number
}

export type SafeRemoteFetchTransport = (
  request: SafeRemoteFetchTransportRequest
) => Promise<SafeRemoteFetchTransportResponse>

/** Whether a redirect onto a different host is followed; see below. */
export type CrossHostRedirectPolicy =
  boolean | ((url: URL) => boolean | Promise<boolean>)

export type SafeRemoteFetchOptions = {
  /**
   * Follow a redirect to a DIFFERENT host (default `true`). Pass `false` when
   * the response is trusted because of WHERE it came from — an ActivityPub
   * object fetched to authenticate it. The caller compares the document's
   * claims against the URL it asked for, so a redirect hop onto another host
   * would let that host answer for the requested one. Pass a function to
   * decide per hop (federation policy on the target, say); it gets the hop's
   * URL. Refused before the redirect is followed, so the other host is never
   * contacted.
   */
  allowCrossHostRedirects?: CrossHostRedirectPolicy
  body?: string
  /** Raw bytes to send instead of `body` (a binary upload). */
  bodyBytes?: Uint8Array
  connectTimeoutInMilliseconds?: number
  headers?: SafeRemoteFetchHeaderSource
  maxBodyBytes?: number
  maxRedirects?: number
  method?: SafeRemoteFetchMethod
  onBodyTooLarge?: 'fail' | 'truncate'
  readTimeoutInMilliseconds?: number
  /**
   * Share keep-alive connections and HTTP/2 sessions with other requests
   * (default `false`). Only for a fixed, instance-wide host no account
   * chooses (a configured provider or service): by default each request gets
   * its own connection, closed after the response, so nothing one account's
   * request opened to a host a user chose carries over to another's. A hop
   * onto another host, and every one after it, never reuses a connection.
   */
  reuseConnections?: boolean
  signal?: AbortSignal
  timeoutInMilliseconds?: number
  url: string
}

export type SafeRemoteFetchResult = {
  body: string
  bodyTruncated: boolean
  headers: Record<string, string | string[] | undefined>
  statusCode: number
  url: string
}

export type SafeRemoteFetch = (
  options: SafeRemoteFetchOptions
) => Promise<SafeRemoteFetchResult>

type ResolveHost = (
  hostname: string,
  options: { signal?: AbortSignal; timeoutInMilliseconds: number }
) => Promise<ResolvedRemoteAddress[]>

export class SafeRemoteFetchError extends Error {
  code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'SafeRemoteFetchError'
    this.code = code
  }
}

// got's RequestError keeps the request it failed on as an enumerable
// `options` (body and headers: a password, a bearer or DPoP token, a client
// assertion), and the logger serializes `err` properties. Hand callers only
// what they read: the message, the code and the stack. Not a
// SafeRemoteFetchError: that class means this helper refused the
// request (an unsafe address, a redirect, a body too large), which callers
// treat as final, while a transport failure may be worth a retry.
class RemoteTransportError extends Error {
  code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'RemoteTransportError'
    this.code = code
  }
}

const toSafeTransportError = (error: unknown): unknown => {
  if (
    !(error instanceof Error) ||
    error instanceof SafeRemoteFetchError ||
    !('options' in error)
  ) {
    return error
  }
  const safe = new RemoteTransportError(
    error.message,
    (error as NodeJS.ErrnoException).code ?? 'ERR_REMOTE_FETCH'
  )
  safe.stack = error.stack
  return safe
}

const createUnsafeUrlError = (message: string) =>
  new SafeRemoteFetchError(message, 'ERR_UNSAFE_REMOTE_URL')

const createCrossHostRedirectError = () =>
  new SafeRemoteFetchError(
    'Cross-host redirect refused',
    'ERR_CROSS_HOST_REDIRECT'
  )

const createResponseTooLargeError = () =>
  new SafeRemoteFetchError('Response body too large', 'ERR_RESPONSE_TOO_LARGE')

const createAbortedError = () => {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw createAbortedError()
  }
}

const awaitWithAbort = <T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onResolveAfterAbort?: (value: T) => void
): Promise<T> => {
  if (!signal) return promise
  if (signal.aborted) {
    promise.then(onResolveAfterAbort, () => {})
    return Promise.reject(createAbortedError())
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(createAbortedError())
    }

    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) {
          onResolveAfterAbort?.(value)
          return
        }
        settled = true
        cleanup()
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
    )
  })
}

const isLocalhostHostname = (hostname: string) => {
  const normalizedHostname = normalizeHostname(hostname)
  if (normalizedHostname === 'localhost') return true

  return isLoopbackAddress(normalizedHostname)
}

const allowsDevelopmentLocalhost = (url: URL) =>
  process.env.NODE_ENV === 'development' && isLocalhostHostname(url.hostname)

const assertAllowedProtocol = (url: URL, allowPrivateNetwork: boolean) => {
  if (url.protocol === 'https:') return
  if (
    url.protocol === 'http:' &&
    (allowPrivateNetwork || allowsDevelopmentLocalhost(url))
  ) {
    return
  }

  throw createUnsafeUrlError(
    allowPrivateNetwork
      ? 'Only HTTP and HTTPS remote URLs are allowed'
      : 'Only HTTPS remote URLs are allowed'
  )
}

// The resolver's codes for a name that has no address records.
const NO_RECORD_CODES = new Set(['ENOTFOUND', 'ENODATA'])

// A name that did not resolve, coded as `dns.lookup`'s errors are, so the
// retry and delivery rules that read those codes still apply.
const createResolveError = (
  code: 'ENOTFOUND' | 'EAI_AGAIN',
  message: string
): NodeJS.ErrnoException => Object.assign(new Error(message), { code })

/**
 * Resolves `hostname` by asking the name servers directly, A and AAAA in
 * parallel, and gives up at the deadline. Not `dns.lookup`: that runs, with no
 * time limit, on the thread pool file reads and password hashes share, so a
 * slow name server a remote host points at would hold them all up. It reads
 * neither the hosts file nor the search domains, so `localhost` is answered
 * here; whether loopback may be called is still the address policy's call.
 * Trailing dots are dropped first (`localhost.` is `localhost`). Once A
 * answers with addresses AAAA gets `RESOLVE_SECOND_FAMILY_GRACE_MS` and is
 * then cancelled; an AAAA answer starts no grace, so A has until the deadline
 * and an IPv4-only server is never pinned to IPv6 because A was a little
 * slower. `signal` cancels the lot.
 * A name the name servers do not resolve throws as `dns.lookup` did, so
 * callers keep retrying a passing DNS outage: `ENOTFOUND` for a name with no
 * records, `EAI_AGAIN` for any other failure, a deadline passed included
 * ('Remote host name did not resolve in time').
 */
export const resolveHostWithDeadline = async (
  hostname: string,
  {
    signal,
    timeoutInMilliseconds = DEFAULT_RESOLVE_HOST_TIMEOUT_MS
  }: { signal?: AbortSignal; timeoutInMilliseconds?: number } = {}
): Promise<ResolvedRemoteAddress[]> => {
  throwIfAborted(signal)
  const name = normalizeHostname(hostname).replace(/\.+$/, '')
  if (!name) {
    throw createResolveError('ENOTFOUND', 'Unable to resolve remote host')
  }
  const ipVersion = net.isIP(name)
  if (ipVersion === 4 || ipVersion === 6) {
    return [{ address: name, family: ipVersion }]
  }
  if (name === 'localhost' || name.endsWith('.localhost')) {
    return [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 }
    ]
  }

  // `Resolver` and `setTimeout` take only an integer up to 2^31 - 1.
  const timeout = Math.min(
    Math.max(Math.ceil(timeoutInMilliseconds) || 1, 1),
    MAX_TIMER_MS
  )
  // The resolver's own timeout is per name server: split the deadline across
  // them, so a silent first one leaves time to ask the next.
  const resolver = new Resolver({
    timeout: Math.max(
      1,
      Math.floor(timeout / Math.max(getServers().length, 1))
    ),
    tries: 1
  })
  const cancel = () => resolver.cancel()
  let timedOut = false
  const deadline = setTimeout(() => {
    timedOut = true
    cancel()
  }, timeout)
  let grace: ReturnType<typeof setTimeout> | undefined
  // Only A starts it: see above.
  const startGrace = (answer: string[]) => {
    if (answer.length > 0) {
      grace ??= setTimeout(cancel, RESOLVE_SECOND_FAMILY_GRACE_MS)
    }
    return answer
  }
  signal?.addEventListener('abort', cancel, { once: true })
  const [v4, v6] = await Promise.allSettled([
    resolver.resolve4(name).then(startGrace),
    resolver.resolve6(name)
  ]).finally(() => {
    clearTimeout(deadline)
    clearTimeout(grace)
    signal?.removeEventListener('abort', cancel)
  })
  throwIfAborted(signal)
  const addresses: ResolvedRemoteAddress[] = [
    ...(v4.status === 'fulfilled'
      ? v4.value.map((address) => ({ address, family: 4 as const }))
      : []),
    ...(v6.status === 'fulfilled'
      ? v6.value.map((address) => ({ address, family: 6 as const }))
      : [])
  ]
  if (addresses.length > 0) return addresses
  if (timedOut) {
    throw createResolveError(
      'EAI_AGAIN',
      'Remote host name did not resolve in time'
    )
  }
  const failures = [v4, v6].flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length > 0) {
    const noRecords = failures.every((reason) =>
      NO_RECORD_CODES.has((reason as NodeJS.ErrnoException)?.code ?? '')
    )
    throw createResolveError(
      noRecords ? 'ENOTFOUND' : 'EAI_AGAIN',
      'Unable to resolve remote host'
    )
  }
  return addresses
}

const resolveSafeAddresses = async ({
  allowPrivateNetwork,
  resolveHost,
  signal,
  timeoutInMilliseconds,
  url
}: {
  allowPrivateNetwork: boolean
  resolveHost: ResolveHost
  signal?: AbortSignal
  timeoutInMilliseconds: number
  url: URL
}) => {
  const addresses = await resolveHost(url.hostname, {
    ...(signal ? { signal } : {}),
    timeoutInMilliseconds
  })
  if (addresses.length === 0) {
    throw createUnsafeUrlError('Unable to resolve remote host')
  }

  if (allowPrivateNetwork) {
    // Plain http only to the private network the option is for: a public
    // host still needs https, so a key never crosses the internet in clear.
    const publicAddress =
      url.protocol === 'http:'
        ? addresses.find(({ address }) => !isUnsafeAddress(address))
        : undefined
    if (publicAddress) {
      throw createUnsafeUrlError(
        `Plain HTTP is only allowed to a private address, not ${publicAddress.address}`
      )
    }
  } else {
    const allowDevelopmentLocalhost = allowsDevelopmentLocalhost(url)
    const unsafeAddress = addresses.find(({ address }) =>
      allowDevelopmentLocalhost
        ? !isLoopbackAddress(address)
        : isUnsafeAddress(address)
    )
    if (unsafeAddress) {
      throw createUnsafeUrlError(
        `Unsafe remote address: ${unsafeAddress.address}`
      )
    }
  }

  return addresses
}

export const createFixedDnsLookup = (
  resolvedAddresses: ResolvedRemoteAddress[]
): OptionsInit['dnsLookup'] =>
  ((_hostname: string, optionsOrCallback: unknown, maybeCallback: unknown) => {
    const rawOptions =
      typeof optionsOrCallback === 'function' ? undefined : optionsOrCallback
    const options =
      typeof rawOptions === 'number'
        ? { family: rawOptions as 0 | 4 | 6 }
        : (rawOptions as { all?: boolean; family?: 0 | 4 | 6 } | undefined)
    const callback = (
      typeof optionsOrCallback === 'function'
        ? optionsOrCallback
        : maybeCallback
    ) as
      | ((
          error: NodeJS.ErrnoException | null,
          address: string,
          family: 4 | 6
        ) => void)
      | ((
          error: NodeJS.ErrnoException | null,
          addresses: ResolvedRemoteAddress[]
        ) => void)
      | undefined

    if (!callback) return

    const requestedFamily = options?.family
    const filterByRequestedFamily = ({ family }: ResolvedRemoteAddress) =>
      requestedFamily === undefined ||
      requestedFamily === 0 ||
      family === requestedFamily

    if (options?.all) {
      ;(
        callback as (
          error: NodeJS.ErrnoException | null,
          addresses: ResolvedRemoteAddress[]
        ) => void
      )(null, resolvedAddresses.filter(filterByRequestedFamily))
      return
    }

    const resolvedAddress =
      resolvedAddresses.find(filterByRequestedFamily) ?? resolvedAddresses[0]
    if (!resolvedAddress) return
    ;(
      callback as (
        error: NodeJS.ErrnoException | null,
        address: string,
        family: 4 | 6
      ) => void
    )(null, resolvedAddress.address, resolvedAddress.family)
  }) as OptionsInit['dnsLookup']

const sharedFixedDnsLookups = new Map<string, OptionsInit['dnsLookup']>()

// got keys an HTTP/2 session on the lookup function, so an opted-in request
// reuses one lookup per checked address set (in order), or every request
// would open a session of its own. That sharing is HTTP/2's: an opted-in host
// that answers over HTTP/1.1 uses got's shared keep-alive agent, pooled by
// host and port. The limit caps the cached lookups, not the sessions; the
// oldest is dropped past it.
const getSharedFixedDnsLookup = (
  resolvedAddresses: ResolvedRemoteAddress[]
) => {
  const key = resolvedAddresses
    .map(({ address, family }) => `${family}:${address}`)
    .join(',')
  let lookup = sharedFixedDnsLookups.get(key)
  if (!lookup) {
    lookup = createFixedDnsLookup(resolvedAddresses)
    sharedFixedDnsLookups.set(key, lookup)
    if (sharedFixedDnsLookups.size > SHARED_FIXED_DNS_LOOKUP_LIMIT) {
      const oldest = sharedFixedDnsLookups.keys().next().value
      if (oldest !== undefined) sharedFixedDnsLookups.delete(oldest)
    }
  }
  return lookup
}

const gotTransport: SafeRemoteFetchTransport = async ({
  body,
  bodyBytes,
  connectTimeoutInMilliseconds,
  headers,
  method,
  readTimeoutInMilliseconds,
  resolvedAddresses,
  reuseConnections,
  signal,
  url
}) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortedError())
      return
    }

    const options: OptionsInit = {
      body: bodyBytes ? Buffer.from(bodyBytes) : body,
      dnsLookup: reuseConnections
        ? getSharedFixedDnsLookup(resolvedAddresses)
        : createFixedDnsLookup(resolvedAddresses),
      followRedirect: false,
      headers,
      ...(reuseConnections
        ? // got's shared keep-alive agents and HTTP/2 sessions.
          { http2: true }
        : // HTTP/1.1 only: http2-wrapper keeps one global session cache.
          // An agent of its own without keep-alive closes the connection
          // after the response, and keeps no TLS session to resume.
          {
            agent: {
              http: new http.Agent({ keepAlive: false }),
              https: new https.Agent({ keepAlive: false, maxCachedSessions: 0 })
            },
            http2: false
          }),
      method,
      retry: RETRY_DISABLED,
      throwHttpErrors: false,
      timeout: {
        connect: connectTimeoutInMilliseconds,
        request: connectTimeoutInMilliseconds + readTimeoutInMilliseconds,
        response: readTimeoutInMilliseconds,
        socket: readTimeoutInMilliseconds
      }
    }
    const stream = got.stream(url.toString(), options)
    const responseBody = new PassThrough()
    let settled = false

    const cleanupSignal = () => {
      signal?.removeEventListener('abort', onAbort)
    }

    const rejectBeforeResponse = (error: Error) => {
      if (settled) return
      settled = true
      cleanupSignal()
      reject(signal?.aborted ? createAbortedError() : error)
    }

    const forwardStreamError = (error: Error) => {
      cleanupSignal()
      queueMicrotask(() => {
        responseBody.destroy(signal?.aborted ? createAbortedError() : error)
      })
    }

    const onAbort = () => {
      const abortError = createAbortedError()
      if (!settled) {
        settled = true
        cleanupSignal()
        stream.off('error', rejectBeforeResponse)
        // Absorb any subsequent error emitted by stream destruction so Node
        // does not treat it as an unhandled 'error' event.
        stream.on('error', () => {})
        if (!stream.destroyed) stream.destroy()
        responseBody.destroy()
        reject(abortError)
        return
      }

      cleanupSignal()
      stream.off('error', forwardStreamError)
      // Absorb any subsequent error emitted by stream destruction so Node
      // does not treat it as an unhandled 'error' event if responseBody closed first.
      stream.on('error', () => {})
      if (!stream.destroyed) stream.destroy()
      responseBody.destroy(abortError)
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    stream.once('error', rejectBeforeResponse)
    stream.once('response', (response) => {
      if (settled) return
      settled = true
      stream.off('error', rejectBeforeResponse)
      stream.on('error', forwardStreamError)
      responseBody.once('close', () => {
        cleanupSignal()
        stream.off('error', forwardStreamError)
        if (!stream.destroyed) stream.destroy()
      })
      stream.pipe(responseBody)
      resolve({
        body: responseBody,
        headers: response.headers,
        statusCode: response.statusCode
      })
    })
  })

const compactHeaders = (headers: SafeRemoteFetchHeaders = {}) =>
  Object.fromEntries(
    Object.entries(headers).filter(
      (entry): entry is [string, string | string[]] => {
        const [, value] = entry
        return typeof value !== 'undefined'
      }
    )
  )

const stripHeaders = (
  headers: SafeRemoteFetchHeaders,
  headersToStrip: Set<string>
) => {
  const normalizedHeaders = compactHeaders(headers)
  for (const key of Object.keys(normalizedHeaders)) {
    if (headersToStrip.has(key.toLowerCase())) {
      delete normalizedHeaders[key]
    }
  }

  return normalizedHeaders
}

const buildHeaders = ({
  headers,
  previousUrl,
  url
}: {
  headers: SafeRemoteFetchHeaders
  previousUrl?: URL
  url: URL
}) => {
  const normalizedHeaders = compactHeaders(headers)
  const isCrossHostRedirect = previousUrl && previousUrl.host !== url.host

  for (const key of Object.keys(normalizedHeaders)) {
    const normalizedKey = key.toLowerCase()
    if (normalizedKey === 'host') delete normalizedHeaders[key]
    if (isCrossHostRedirect && SENSITIVE_REDIRECT_HEADERS.has(normalizedKey)) {
      delete normalizedHeaders[key]
    }
  }

  return {
    ...normalizedHeaders,
    host: url.host
  }
}

const getRequestHeaders = ({
  body,
  headers,
  headersToStrip,
  method,
  previousUrl,
  url
}: {
  body?: string
  headers: SafeRemoteFetchHeaderSource
  headersToStrip?: Set<string>
  method: SafeRemoteFetchMethod
  previousUrl?: URL
  url: URL
}) => {
  let effectiveHeaders =
    typeof headers === 'function' ? headers({ body, method, url }) : headers

  if (headersToStrip && headersToStrip.size > 0) {
    effectiveHeaders = stripHeaders(effectiveHeaders, headersToStrip)
  }

  return buildHeaders({
    headers: effectiveHeaders,
    previousUrl,
    url
  })
}

const readResponseBody = async (
  response: SafeRemoteFetchTransportResponse,
  maxBodyBytes: number,
  onBodyTooLarge: 'fail' | 'truncate' = 'fail',
  signal?: AbortSignal
) => {
  if (signal?.aborted) {
    response.body.destroy()
    throw createAbortedError()
  }

  const declaredLength = Number(
    getHeaderValue(response.headers, 'content-length')
  )
  if (
    onBodyTooLarge === 'fail' &&
    Number.isFinite(declaredLength) &&
    declaredLength > maxBodyBytes
  ) {
    const error = createResponseTooLargeError()
    response.body.destroy()
    throw error
  }

  const chunks: Buffer[] = []
  let bodyBytes = 0
  let bodyTruncated = false
  const onAbort = () => {
    response.body.destroy(createAbortedError())
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    for await (const chunk of response.body) {
      if (signal?.aborted) {
        response.body.destroy()
        throw createAbortedError()
      }
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const newTotal = bodyBytes + buffer.byteLength

      if (newTotal > maxBodyBytes) {
        if (onBodyTooLarge === 'truncate') {
          const remaining = maxBodyBytes - bodyBytes
          if (remaining > 0) {
            chunks.push(buffer.subarray(0, remaining))
          }
          bodyTruncated = true
          response.body.destroy()
          break
        }

        const error = createResponseTooLargeError()
        response.body.destroy()
        throw error
      }

      bodyBytes = newTotal
      chunks.push(buffer)
    }
  } catch (error) {
    if (signal?.aborted) {
      throw createAbortedError()
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }

  if (signal?.aborted) {
    throw createAbortedError()
  }

  return {
    body: Buffer.concat(chunks).toString('utf8'),
    bodyTruncated
  }
}

const getRedirectLocation = (
  response: SafeRemoteFetchTransportResponse,
  currentUrl: URL
) => {
  if (!REDIRECT_STATUS_CODES.has(response.statusCode)) return null

  const location = getHeaderValue(response.headers, 'location')
  if (!location) return null

  const redirectUrl = new URL(location, currentUrl)
  redirectUrl.username = ''
  redirectUrl.password = ''
  return redirectUrl
}

const stripBodyHeaders = (headers: SafeRemoteFetchHeaders) =>
  stripHeaders(headers, BODY_REDIRECT_HEADERS)

const getDynamicHeadersToStrip = ({
  shouldStripBodyHeaders,
  shouldStripSensitiveHeaders
}: {
  shouldStripBodyHeaders: boolean
  shouldStripSensitiveHeaders: boolean
}) => {
  return new Set([
    ...(shouldStripBodyHeaders ? DYNAMIC_BODY_REDIRECT_HEADERS : []),
    ...(shouldStripSensitiveHeaders ? SENSITIVE_REDIRECT_HEADERS : [])
  ])
}

export const createSafeRemoteFetch = ({
  allowPrivateNetwork = false,
  resolveHost = resolveHostWithDeadline,
  transport = gotTransport
}: {
  allowPrivateNetwork?: boolean
  resolveHost?: ResolveHost
  transport?: SafeRemoteFetchTransport
} = {}): SafeRemoteFetch => {
  const fetchRemote = async ({
    allowCrossHostRedirects = true,
    body,
    bodyBytes,
    connectTimeoutInMilliseconds,
    headers = {},
    maxBodyBytes = DEFAULT_SAFE_REMOTE_FETCH_MAX_BODY_BYTES,
    maxRedirects = DEFAULT_SAFE_REMOTE_FETCH_MAX_REDIRECTS,
    method = 'GET',
    onBodyTooLarge = 'fail',
    readTimeoutInMilliseconds,
    reuseConnections = false,
    signal,
    timeoutInMilliseconds = 10000,
    url
  }: SafeRemoteFetchOptions): Promise<SafeRemoteFetchResult> => {
    throwIfAborted(signal)

    let currentUrl = new URL(url)
    currentUrl.username = ''
    currentUrl.password = ''

    let currentBody = body
    let currentBodyBytes = bodyBytes
    let currentHeaders = headers
    let currentMethod = method
    let previousUrl: URL | undefined
    let shouldStripDynamicBodyHeaders = false
    let shouldStripDynamicSensitiveHeaders = false
    // A hop onto another host, and every one after it, never reuses a
    // connection: the redirect, not the caller, chose that host.
    let hopReusesConnections = reuseConnections
    let redirectCount = 0
    const connectTimeout = connectTimeoutInMilliseconds ?? timeoutInMilliseconds
    const readTimeout = readTimeoutInMilliseconds ?? timeoutInMilliseconds
    const effectiveMaxRedirects = Math.min(
      Math.max(0, maxRedirects),
      DEFAULT_SAFE_REMOTE_FETCH_MAX_REDIRECTS
    )

    while (true) {
      throwIfAborted(signal)
      assertAllowedProtocol(currentUrl, allowPrivateNetwork)
      const requestHeaders = getRequestHeaders({
        body: currentBody,
        headers: currentHeaders,
        headersToStrip:
          typeof currentHeaders === 'function'
            ? getDynamicHeadersToStrip({
                shouldStripBodyHeaders: shouldStripDynamicBodyHeaders,
                shouldStripSensitiveHeaders: shouldStripDynamicSensitiveHeaders
              })
            : undefined,
        method: currentMethod,
        previousUrl,
        url: currentUrl
      })
      const resolveStartedAt = performance.now()
      const resolvedAddresses = await awaitWithAbort(
        resolveSafeAddresses({
          allowPrivateNetwork,
          resolveHost,
          ...(signal ? { signal } : {}),
          // A name gets the time a connection would.
          timeoutInMilliseconds: connectTimeout,
          url: currentUrl
        }),
        signal
      )
      // The time the name took comes out of the hop's connect budget, so a
      // hop still costs at most connect + read.
      const hopConnectTimeout = Math.max(
        1,
        Math.round(connectTimeout - (performance.now() - resolveStartedAt))
      )
      const firstResolvedAddress = resolvedAddresses[0]
      if (!firstResolvedAddress) {
        throw createUnsafeUrlError('Unable to resolve remote host')
      }
      const response = await awaitWithAbort(
        transport({
          body: currentBody,
          bodyBytes: currentBodyBytes,
          connectTimeoutInMilliseconds: hopConnectTimeout,
          headers: requestHeaders,
          method: currentMethod,
          readTimeoutInMilliseconds: readTimeout,
          resolvedAddress: firstResolvedAddress,
          resolvedAddresses,
          reuseConnections: hopReusesConnections,
          ...(signal ? { signal } : {}),
          url: currentUrl
        }),
        signal,
        (lateResponse) => {
          lateResponse.body.destroy()
        }
      )
      if (signal?.aborted) {
        response.body.destroy()
        throw createAbortedError()
      }
      const redirectUrl = getRedirectLocation(response, currentUrl)
      if (!redirectUrl) {
        const { body: responseBody, bodyTruncated } = await readResponseBody(
          response,
          maxBodyBytes,
          onBodyTooLarge,
          signal
        )
        return {
          body: responseBody,
          bodyTruncated,
          headers: response.headers,
          statusCode: response.statusCode,
          url: currentUrl.toString()
        }
      }

      response.body.destroy()
      if (redirectCount >= effectiveMaxRedirects) {
        throw new SafeRemoteFetchError(
          'Too many redirects',
          'ERR_TOO_MANY_REDIRECTS'
        )
      }

      const isCrossHostRedirect = currentUrl.host !== redirectUrl.host
      if (
        isCrossHostRedirect &&
        !(typeof allowCrossHostRedirects === 'function'
          ? // A throwing policy refuses the hop: its error could carry a network
            // code `request()` retries, re-contacting the redirecting host.
            await awaitWithAbort(
              Promise.resolve()
                .then(() => allowCrossHostRedirects(redirectUrl))
                .catch(() => false),
              signal
            )
          : allowCrossHostRedirects)
      ) {
        throw createCrossHostRedirectError()
      }
      throwIfAborted(signal)
      if (isCrossHostRedirect) hopReusesConnections = false
      previousUrl = currentUrl
      currentUrl = redirectUrl
      redirectCount += 1
      if (response.statusCode === 303) {
        currentBody = undefined
        currentBodyBytes = undefined
        currentMethod = 'GET'
      }

      if (typeof currentHeaders === 'function') {
        if (response.statusCode === 303) {
          shouldStripDynamicBodyHeaders = true
        }
        if (isCrossHostRedirect) {
          shouldStripDynamicSensitiveHeaders = true
        }
      } else {
        currentHeaders =
          response.statusCode === 303
            ? stripBodyHeaders(requestHeaders)
            : requestHeaders
      }
    }
  }

  return (options) =>
    fetchRemote(options).catch((error: unknown) => {
      throw toSafeTransportError(error)
    })
}

export const safeRemoteFetch = createSafeRemoteFetch()
