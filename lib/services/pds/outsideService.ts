import { Resolver } from 'node:dns/promises'

import type { RateLimitConsumeResult } from '@/lib/database/domains/rateLimit/types'
import { logger } from '@/lib/utils/logger'
import {
  type ResolvedRemoteAddress,
  type SafeRemoteFetch,
  createSafeRemoteFetch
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
// body a batch of feed feedback. The time is given once to resolve the name,
// once to connect and once to read.
export const OUTSIDE_SERVICE_MAX_BODY_BYTES = 256 * 1024
export const OUTSIDE_SERVICE_TIMEOUT_MS = 5_000

// A host an app chose is not resolved by `dns.lookup`: that runs, with no
// time limit, on the thread pool every other outbound request, file read and
// password hash shares, so a slow name server an account points at would hold
// them all up. This asks the name servers itself and stops at the deadline.
// It reads neither the hosts file nor the search domains.
const resolveOutsideHost = async (
  hostname: string
): Promise<ResolvedRemoteAddress[]> => {
  const resolver = new Resolver({
    timeout: OUTSIDE_SERVICE_TIMEOUT_MS,
    tries: 1
  })
  // The resolver's own timeout is per name server.
  const deadline = setTimeout(
    () => resolver.cancel(),
    OUTSIDE_SERVICE_TIMEOUT_MS
  )
  const [v4, v6] = await Promise.allSettled([
    resolver.resolve4(hostname),
    resolver.resolve6(hostname)
  ])
  clearTimeout(deadline)
  return [
    ...(v4.status === 'fulfilled'
      ? v4.value.map((address) => ({ address, family: 4 as const }))
      : []),
    ...(v6.status === 'fulfilled'
      ? v6.value.map((address) => ({ address, family: 6 as const }))
      : [])
  ]
}

let outsideFetch: SafeRemoteFetch | undefined

/**
 * `safeRemoteFetch` for a host an app chose: a did:web's document and every
 * call to an outside service. A name that does not resolve in time is refused
 * with the error an unsafe address gets.
 */
export const outsideServiceFetch: SafeRemoteFetch = (options) => {
  // Built on first use and not at import: the tests of modules that import
  // this one replace `safeRemoteFetch` with a mock that has no
  // `createSafeRemoteFetch`.
  outsideFetch ??= createSafeRemoteFetch({ resolveHost: resolveOutsideHost })
  return outsideFetch(options)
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

// An https origin on a public host name and the default port, and nothing
// else (no credentials, path, query or fragment).
const toServiceOrigin = (endpoint: unknown): string | null => {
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
    PUBLIC_HOST_PATTERN.test(url.hostname) &&
    (url.pathname === '/' || url.pathname === '') &&
    url.search === '' &&
    url.hash === ''
    ? url.origin
    : null
}

const readDidWebEndpoint = async (
  did: string,
  host: string,
  serviceId: string
): Promise<unknown> => {
  const response = await outsideServiceFetch({
    url: `https://${host}/.well-known/did.json`,
    method: 'GET',
    headers: { accept: 'application/did+ld+json, application/json' },
    maxRedirects: 0,
    allowCrossHostRedirects: false,
    maxBodyBytes: PLC_DIRECTORY_MAX_BODY_BYTES,
    timeoutInMilliseconds: OUTSIDE_SERVICE_TIMEOUT_MS
  })
  if (response.statusCode !== 200) return null
  const document: unknown = JSON.parse(response.body)
  // The document must be the one this DID names, not one the host handed over.
  if (!isRecord(document) || document.id !== did) return null
  const services = Array.isArray(document.service) ? document.service : []
  const found = services.find(
    (service) =>
      isRecord(service) &&
      (service.id === `#${serviceId}` || service.id === `${did}#${serviceId}`)
  )
  return isRecord(found) ? found.serviceEndpoint : null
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
 * answer and nothing is asked or kept.
 */
export const resolveOutsideServiceOrigin = async (
  did: string,
  serviceId: string,
  account: string,
  spendLookup: () => Promise<RateLimitConsumeResult>
): Promise<string | null | RateLimitConsumeResult> => {
  const webHost = did.startsWith('did:web:')
    ? did.slice('did:web:'.length)
    : null
  // No lookup, and nothing remembered, for a DID no directory is asked about.
  if (
    webHost === null
      ? !PLC_DID_PATTERN.test(did)
      : !PUBLIC_HOST_PATTERN.test(webHost)
  ) {
    return null
  }

  const key = `${account} ${did}#${serviceId}`
  const now = Date.now()
  const cached = cache.get(key)
  if (cached && cached.expiresAt > now) return cached.origin

  const budget = await spendLookup()
  if (!budget.allowed) return budget

  let origin: string | null = null
  try {
    origin = toServiceOrigin(
      webHost === null
        ? (await getPlcData(did)).services[serviceId]?.endpoint
        : await readDidWebEndpoint(did, webHost, serviceId)
    )
  } catch (error) {
    logger.info({
      message: 'An atproto service address could not be read',
      did,
      serviceId,
      err: toLoggableError(error)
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
