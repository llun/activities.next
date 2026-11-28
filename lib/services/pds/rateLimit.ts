import { normalizeIP } from '@better-auth/core/utils/ip'
import { NextRequest } from 'next/server'
import { createHash } from 'node:crypto'

import {
  APP_RATE_LIMIT_KEY_PREFIX,
  type RateLimitConsumeResult
} from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'
import { getTrustedClientRateLimitKey } from '@/lib/utils/getTrustedClientIp'
import { logger } from '@/lib/utils/logger'

import { PdsHostedRateLimitedError } from './errors'
import { getPdsGatewayClientIp, hasValidPdsGatewayProof } from './gateway'

export const PDS_SYNC_RATE_LIMIT = 60
export const PDS_SYNC_BLOB_RATE_LIMIT = 120
export const PDS_REPO_READ_RATE_LIMIT = 120
// The shared fallback is a circuit breaker, not a per-client limit: anyone can
// fill it, so it is set high enough that ordinary relay and AppView traffic
// never meets it. Per-client limits need trusted proxy IP headers.
export const PDS_SYNC_ANONYMOUS_RATE_LIMIT = 3_000
export const PDS_SYNC_BLOB_ANONYMOUS_RATE_LIMIT = 6_000
export const PDS_REPO_READ_ANONYMOUS_RATE_LIMIT = 6_000
export const PDS_SYNC_RATE_LIMIT_WINDOW_MS = 60_000

export type PdsRateLimitBucket = 'sync' | 'blob' | 'repo'

const RATE_LIMIT_BY_BUCKET: Record<PdsRateLimitBucket, number> = {
  sync: PDS_SYNC_RATE_LIMIT,
  blob: PDS_SYNC_BLOB_RATE_LIMIT,
  repo: PDS_REPO_READ_RATE_LIMIT
}

const ANONYMOUS_RATE_LIMIT_BY_BUCKET: Record<PdsRateLimitBucket, number> = {
  sync: PDS_SYNC_ANONYMOUS_RATE_LIMIT,
  blob: PDS_SYNC_BLOB_ANONYMOUS_RATE_LIMIT,
  repo: PDS_REPO_READ_ANONYMOUS_RATE_LIMIT
}

let warnedNoClientKey = false
let warnedGatewayWithoutClientIp = false

/** Test helper: lets the one-time gateway warning fire again. */
export const resetPdsGatewayClientIpWarningForTests = (): void => {
  warnedGatewayWithoutClientIp = false
}

const digestClientKey = (value: string): string =>
  createHash('sha256').update(value).digest('hex')

/**
 * The per-client rate-limit key for a PDS request: the client address the PDS
 * gateway passed (with a valid gateway proof; behind it the rightmost proxy
 * hop is the gateway itself), else `getTrustedClientRateLimitKey`. Normalised
 * the same way, so IPv6 collapses to its /64.
 */
export const getPdsClientRateLimitKey = (
  req: NextRequest | Request
): string | undefined => {
  const gatewayIp = getPdsGatewayClientIp(req.headers)
  if (gatewayIp) return normalizeIP(gatewayIp, { ipv6Subnet: 64 })
  // A gateway request without a usable client IP would share the gateway's own
  // address with every other caller: say so once.
  if (hasValidPdsGatewayProof(req.headers) && !warnedGatewayWithoutClientIp) {
    warnedGatewayWithoutClientIp = true
    logger.warn({
      message:
        'A Bluesky PDS gateway request had no usable X-Activity-Next-Client-IP; its rate limits fall back to the proxy address'
    })
  }
  return getTrustedClientRateLimitKey(req)
}

/**
 * Database-backed rate limit for PDS `com.atproto.sync.*`,
 * `com.atproto.sync.getBlob`, and `com.atproto.repo.*` read endpoints.
 *
 * Keyed per client on `getPdsClientRateLimitKey`: the gateway's client IP, or
 * `getTrustedClientRateLimitKey` (requires
 * `ACTIVITIES_TRUST_PROXY_IP_HEADERS=true` — operators should also pin
 * `ACTIVITIES_TRUST_PROXY_IP_HEADER` to their proxy's header so spoofable
 * headers are never trusted). When no trusted client key is available, falls
 * back to a coarse shared bucket per endpoint group (`pds:<bucket>:anonymous`)
 * with a higher limit instead of skipping rate limiting altogether.
 */
export const checkPdsSyncRateLimit = async (
  database: Database,
  req: NextRequest | Request,
  bucket: PdsRateLimitBucket
): Promise<RateLimitConsumeResult> => {
  const clientKey = getPdsClientRateLimitKey(req)
  if (!clientKey && !warnedNoClientKey) {
    warnedNoClientKey = true
    logger.warn({
      message:
        'Bluesky PDS reads have no trusted client IP, so only a shared circuit breaker limits them; set ACTIVITIES_TRUST_PROXY_IP_HEADERS and ACTIVITIES_TRUST_PROXY_IP_HEADER'
    })
  }
  const limit = clientKey
    ? RATE_LIMIT_BY_BUCKET[bucket]
    : ANONYMOUS_RATE_LIMIT_BY_BUCKET[bucket]
  const key = clientKey
    ? `${APP_RATE_LIMIT_KEY_PREFIX}pds-${bucket}:${digestClientKey(clientKey)}`
    : `${APP_RATE_LIMIT_KEY_PREFIX}pds:${bucket}:anonymous`

  return database.consumeRateLimit({
    key,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit,
    windowMs: PDS_SYNC_RATE_LIMIT_WINDOW_MS
  })
}

const DAY_MS = 24 * 60 * 60 * 1000

// Each one submits a PLC operation for the actor's DID, so the directory sees
// every one of them: a day's budget per actor.
export const HOSTED_BLUESKY_RATE_LIMITS = {
  create: 3,
  handle: 10,
  recovery: 10,
  move: 3
} as const

export type HostedBlueskyRateLimitAction =
  keyof typeof HOSTED_BLUESKY_RATE_LIMITS

/**
 * Consumes one hosted-account action for the actor and throws
 * `PdsHostedRateLimitedError` once the day's budget is spent. Call it only
 * after validation, right before the PLC operation it counts.
 */
export const consumeHostedBlueskyRateLimit = async (
  database: Database,
  actorId: string,
  action: HostedBlueskyRateLimitAction
): Promise<void> => {
  const result = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-hosted-${action}:${digestClientKey(actorId)}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: HOSTED_BLUESKY_RATE_LIMITS[action],
    windowMs: DAY_MS
  })
  if (!result.allowed) throw new PdsHostedRateLimitedError()
}

// `com.atproto.server.createSession`: every limit is checked before any
// bcrypt runs, so a flood of guesses costs the server counter updates only.
// The per-domain bcrypt budget (about 10 a second) caps CPU spent on hashing;
// only attempts that will hash count, so junk cannot use it up.
export const PDS_LOGIN_GLOBAL_LIMIT = 3000
export const PDS_LOGIN_IP_LIMIT = 30
// Without a trusted client IP every caller shares one bucket per domain.
export const PDS_LOGIN_ANONYMOUS_IP_LIMIT = 600
export const PDS_LOGIN_IDENTIFIER_LIMIT = 30
export const PDS_LOGIN_WINDOW_MS = 5 * 60_000
export const PDS_LOGIN_FAILURE_LIMIT = 10
// Failures for one account from every client together: bounds guessing spread
// over many addresses without letting one address lock the account out.
export const PDS_LOGIN_ACCOUNT_FAILURE_LIMIT = 100
export const PDS_LOGIN_FAILURE_WINDOW_MS = 15 * 60_000

let warnedNoLoginClientKey = false

export const resetPdsLoginWarningForTests = () => {
  warnedNoLoginClientKey = false
}

const pdsLoginKey = (
  bucket: 'ip' | 'id' | 'fail' | 'fail-all',
  value: string
) => `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-${bucket}:${digestClientKey(value)}`

/**
 * The first sign-in limit, counted before the request body is read: one per
 * trusted client IP (or, without one, a shared bucket per domain). Answers it
 * with the client key the account limits are scoped to.
 */
export const consumePdsLoginClientLimit = async (
  database: Database,
  req: NextRequest | Request,
  domain: string
): Promise<RateLimitConsumeResult & { clientKey: string | null }> => {
  const clientKey = getTrustedClientRateLimitKey(req) ?? null
  if (!clientKey && !warnedNoLoginClientKey) {
    warnedNoLoginClientKey = true
    logger.warn({
      message:
        'Bluesky app sign-in has no trusted client IP, so only shared per-domain limits apply; set ACTIVITIES_TRUST_PROXY_IP_HEADERS and pin ACTIVITIES_TRUST_PROXY_IP_HEADER'
    })
  }
  const ip = await database.consumeRateLimit({
    key: clientKey
      ? pdsLoginKey('ip', clientKey)
      : `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-ip:anonymous:${domain}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: clientKey ? PDS_LOGIN_IP_LIMIT : PDS_LOGIN_ANONYMOUS_IP_LIMIT,
    windowMs: PDS_LOGIN_WINDOW_MS
  })
  return { ...ip, clientKey }
}

/**
 * Who a sign-in's account limits count against: the repo DID when the
 * identifier resolves (so its handle and DID share one budget), else the
 * identifier as typed, scoped to the trusted client key when there is one.
 */
export type PdsLoginAccountKey = {
  accountKey: string
  clientKey: string | null
}

const scopedAccountKey = ({ accountKey, clientKey }: PdsLoginAccountKey) =>
  clientKey ? `${accountKey}|${clientKey}` : accountKey

/**
 * Counts one attempt against the account (from this client) and peeks at its
 * failures, from this client and, with a client key, from every client. Run
 * after the identifier lookup and before any bcrypt.
 */
export const consumePdsLoginAccountLimit = async (
  database: Database,
  key: PdsLoginAccountKey
): Promise<RateLimitConsumeResult> => {
  const scoped = scopedAccountKey(key)
  const attempts = await database.consumeRateLimit({
    key: pdsLoginKey('id', scoped),
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_LOGIN_IDENTIFIER_LIMIT,
    windowMs: PDS_LOGIN_WINDOW_MS
  })
  if (!attempts.allowed) return attempts
  const failures = await database.checkRateLimit({
    key: pdsLoginKey('fail', scoped),
    limit: PDS_LOGIN_FAILURE_LIMIT
  })
  if (!failures.allowed || !key.clientKey) return failures
  return database.checkRateLimit({
    key: pdsLoginKey('fail-all', key.accountKey),
    limit: PDS_LOGIN_ACCOUNT_FAILURE_LIMIT
  })
}

/**
 * Counts one bcrypt against the domain's budget: call it only for a sign-in
 * that will hash (a well-formed app password that passed the client and
 * account limits), so malformed or refused requests never spend it.
 */
export const consumePdsLoginBcryptBudget = (
  database: Database,
  domain: string
): Promise<RateLimitConsumeResult> =>
  database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-global:${domain}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_LOGIN_GLOBAL_LIMIT,
    windowMs: PDS_LOGIN_WINDOW_MS
  })

/** Counts a failed sign-in against the account, per client and overall. */
export const recordPdsLoginFailure = async (
  database: Database,
  key: PdsLoginAccountKey
): Promise<void> => {
  await database.consumeRateLimit({
    key: pdsLoginKey('fail', scopedAccountKey(key)),
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_LOGIN_FAILURE_LIMIT,
    windowMs: PDS_LOGIN_FAILURE_WINDOW_MS
  })
  if (key.clientKey) {
    await database.consumeRateLimit({
      key: pdsLoginKey('fail-all', key.accountKey),
      keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
      limit: PDS_LOGIN_ACCOUNT_FAILURE_LIMIT,
      windowMs: PDS_LOGIN_FAILURE_WINDOW_MS
    })
  }
}

// Signed-in Bluesky app calls a PDS forwards to another service (AppView,
// chat, moderation): per account, so one session cannot spend the server's
// outbound budget, and checked before any upstream request.
export const PDS_PROXY_RATE_LIMIT = 3000
export const PDS_PROXY_RATE_LIMIT_WINDOW_MS = 5 * 60_000

/** Consumes one proxied call for the signed-in account `did`. */
export const consumePdsProxyRateLimit = (
  database: Database,
  did: string
): Promise<RateLimitConsumeResult> =>
  database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-proxy:${digestClientKey(did)}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_PROXY_RATE_LIMIT,
    windowMs: PDS_PROXY_RATE_LIMIT_WINDOW_MS
  })
