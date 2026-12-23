import type { RateLimitConsumeResult } from '@/lib/database/domains/rateLimit/types'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetch,
  createSafeRemoteFetch,
  resolveHostWithDeadline
} from '@/lib/utils/safeRemoteFetch'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { PLC_DIRECTORY_MAX_BODY_BYTES, getPlcData } from './plc'

// The address of a labeler or feed generator a signed-in app names: the only
// services reached at an address read from a DID document instead of from
// configuration. Every lookup and every later call goes through
// `safeRemoteFetch` (https, public addresses, no redirects).

// The app chooses these services, so each is held to far less than Bluesky's
// own. A call carries and answers at most this much: the largest answer any
// of them gives is a page of a subject's moderation history, and the largest
// body a batch of feed feedback. Resolve and connect share one budget (the
// name's time comes out of the connect timeout); the read gets its own.
export const OUTSIDE_SERVICE_MAX_BODY_BYTES = 256 * 1024
export const OUTSIDE_SERVICE_TIMEOUT_MS = 5_000

let outsideFetch: SafeRemoteFetch | undefined

/**
 * `safeRemoteFetch` for a host an app chose: a did:web's document and every
 * call to an outside service. Its name gets `OUTSIDE_SERVICE_TIMEOUT_MS` to
 * resolve, from the shared resolver (no thread pool, no hosts file); one that
 * does not resolve, in time or at all, is refused with the error an unsafe
 * address gets. A connection is never reused: any account can name the host.
 */
export const outsideServiceFetch: SafeRemoteFetch = (options) => {
  // Built on first use and not at import: the tests of modules that import
  // this one replace `safeRemoteFetch` with a mock that has no
  // `createSafeRemoteFetch`.
  outsideFetch ??= createSafeRemoteFetch({
    // A name that does not resolve gets the one answer an unsafe address
    // gets, so an app cannot tell a missing name from an internal one.
    resolveHost: (hostname, { signal }) =>
      resolveHostWithDeadline(hostname, {
        ...(signal ? { signal } : {}),
        timeoutInMilliseconds: OUTSIDE_SERVICE_TIMEOUT_MS
      }).catch(() => [])
  })
  return outsideFetch({ ...options, reuseConnections: false })
}

const FOUND_TTL_MS = 10 * 60 * 1000
const MISSING_TTL_MS = 60 * 1000
// More than a handful of accounts can add while an entry lasts (60 lookups per
// 5 minutes each): entries are dropped oldest first whoever added them, so a
// cap a few accounts could fill would let them count another's lookups.
const MAX_CACHED_SERVICES = 10_000

// shortcut: one cache per process, so each instance does its own lookups; move it to the database if lookups show up in the PLC directory's limits.
const cache = new Map<string, { origin: string | null; expiresAt: number }>()

// A did:plc as the directory issues them.
const PLC_DID_PATTERN = /^did:plc:[a-z2-7]{24}$/

// A public host name alone: no port, path, IP address or single-label name
// such as `localhost`. The host of a did:web an atproto service may use, and
// of the address a service may have.
const PUBLIC_HOST_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/

// An https address on a public host name and the default port, with no
// credentials.
const toPublicHttpsUrl = (endpoint: unknown): URL | null => {
  if (typeof endpoint !== 'string') return null
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return null
  }
  return url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.port === '' &&
    PUBLIC_HOST_PATTERN.test(url.hostname)
    ? url
    : null
}

// Such an address that is an origin and nothing else (no path, query or
// fragment).
const toServiceOrigin = (endpoint: unknown): string | null => {
  const url = toPublicHttpsUrl(endpoint)
  return url &&
    (url.pathname === '/' || url.pathname === '') &&
    url.search === '' &&
    url.hash === ''
    ? url.origin
    : null
}

/**
 * The https origin XRPC calls to `endpoint` go to, or null when it is not a
 * public https address on the default port. A path is dropped, as atproto's own
 * clients drop it.
 */
export const toPublicHttpsOrigin = (endpoint: string): string | null =>
  toPublicHttpsUrl(endpoint)?.origin ?? null

// The host of a did:web that names a public host alone, or null.
const getDidWebHost = (did: string): string | null => {
  const host = did.startsWith('did:web:') ? did.slice('did:web:'.length) : ''
  return PUBLIC_HOST_PATTERN.test(host) ? host : null
}

/** Whether a directory or host is ever asked about `did`. */
export const isResolvableDid = (did: string): boolean =>
  PLC_DID_PATTERN.test(did) || getDidWebHost(did) !== null

/** Whether an HTTP status says nothing but "not now". */
export const isTransientStatus = (statusCode: number): boolean =>
  statusCode === 408 || statusCode === 429 || statusCode >= 500

/** The error's own code, when it has one: its message can name a host. */
export const readErrorCode = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

/**
 * The document a did:web's own host serves for it, or null when the DID names
 * no public host, the answer is not a 200, or the document is another DID's.
 * Throws when the host gave no answer about the DID: it could not be reached,
 * is failing (`isTransientStatus`) or sent something other than JSON.
 */
export const readDidWebDocument = async (
  did: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<Record<string, unknown> | null> => {
  const host = getDidWebHost(did)
  if (!host) return null
  const response = await outsideServiceFetch({
    url: `https://${host}/.well-known/did.json`,
    method: 'GET',
    headers: { accept: 'application/did+ld+json, application/json' },
    maxRedirects: 0,
    allowCrossHostRedirects: false,
    maxBodyBytes: PLC_DIRECTORY_MAX_BODY_BYTES,
    timeoutInMilliseconds: OUTSIDE_SERVICE_TIMEOUT_MS,
    ...(signal ? { signal } : {})
  })
  if (isTransientStatus(response.statusCode)) {
    throw Object.assign(
      new Error(`The did:web host answered ${response.statusCode}`),
      { statusCode: response.statusCode }
    )
  }
  if (response.statusCode !== 200) return null
  const document: unknown = JSON.parse(response.body)
  // The document must be the one this DID names, not one the host handed over.
  return isRecord(document) && document.id === did ? document : null
}

/** The entry of a DID document's list whose id is `#<id>` or `<did>#<id>`. */
export const findDidDocumentEntry = (
  document: Record<string, unknown>,
  list: 'service' | 'verificationMethod',
  id: string
): Record<string, unknown> | null => {
  const entries = document[list]
  if (!Array.isArray(entries)) return null
  const found: unknown = entries.find(
    (entry) =>
      isRecord(entry) &&
      (entry.id === `#${id}` || entry.id === `${document.id}#${id}`)
  )
  return isRecord(found) ? found : null
}

const readDidWebEndpoint = async (
  did: string,
  serviceId: string,
  signal?: AbortSignal
): Promise<unknown> => {
  const document = await readDidWebDocument(did, { signal })
  return document
    ? findDidDocumentEntry(document, 'service', serviceId)?.serviceEndpoint
    : null
}

const cacheKey = (did: string, serviceId: string, account: string) =>
  `${account} ${did}#${serviceId}`

/**
 * Forgets what `resolveOutsideServiceOrigin` remembers of the service for
 * `account`, a missing address too, so the next call reads it again.
 */
export const forgetOutsideServiceOrigin = (
  did: string,
  serviceId: string,
  account: string
): void => {
  cache.delete(cacheKey(did, serviceId, account))
}

/**
 * The https origin of `did`'s service `serviceId` (no `#`), from its DID
 * document: the PLC directory for a did:plc, the host's own
 * `/.well-known/did.json` for a did:web. Null when the DID is of another kind,
 * the document cannot be read, it lacks the service, or the address is not a
 * plain https origin. Found addresses are kept for 10 minutes and failed
 * lookups for one, so a repeated call asks no directory again; they are kept
 * for `account` alone, because a shared memory would tell one account, by the
 * answer or its timing, which services another has used. `spendLookup` is
 * asked before a directory or host is; when it refuses, its refusal is the
 * answer and nothing is asked or kept. With `isPrivate`, whom the account deals
 * with is not for the log: a failed lookup leaves the error's name, code and
 * HTTP status there, not the DID. `signal` ends the lookup.
 */
export const resolveOutsideServiceOrigin = async <
  T extends RateLimitConsumeResult
>(
  did: string,
  serviceId: string,
  account: string,
  spendLookup: () => Promise<T>,
  {
    isPrivate = false,
    signal
  }: { isPrivate?: boolean; signal?: AbortSignal } = {}
): Promise<string | null | T> => {
  // No lookup, and nothing remembered, for a DID no directory is asked about.
  if (!isResolvableDid(did)) return null

  const key = cacheKey(did, serviceId, account)
  const now = Date.now()
  const cached = cache.get(key)
  if (cached && cached.expiresAt > now) return cached.origin

  const budget = await spendLookup()
  if (!budget.allowed) return budget

  let origin: string | null = null
  try {
    origin = toServiceOrigin(
      PLC_DID_PATTERN.test(did)
        ? (await getPlcData(did, { signal })).services[serviceId]?.endpoint
        : await readDidWebEndpoint(did, serviceId, signal)
    )
  } catch (error) {
    logger.info({
      message: 'An atproto service address could not be read',
      serviceId,
      ...(isPrivate
        ? {
            error: error instanceof Error ? error.name : 'unknown error',
            code: readErrorCode(error),
            statusCode:
              (error as { statusCode?: unknown } | null)?.statusCode ?? null
          }
        : { did, err: toLoggableError(error) })
    })
  }

  cache.delete(key)
  if (cache.size >= MAX_CACHED_SERVICES) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(key, {
    origin,
    expiresAt: now + (origin ? FOUND_TTL_MS : MISSING_TTL_MS)
  })
  return origin
}
