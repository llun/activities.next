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

// The reference PDS's public read limit: one shared per-address bucket of
// 3,000 requests per 5 minutes for every public read and firehose connection,
// except `com.atproto.sync.getRepo`, which does not consume it and has its own
// 6,000 per 5 minutes per address.
export const PDS_PUBLIC_READ_RATE_LIMIT = 3_000
export const PDS_GET_REPO_RATE_LIMIT = 6_000
export const PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS = 5 * 60_000
// The shared fallbacks are circuit breakers, not per-client limits: anyone can
// fill them, so they keep the old per-minute capacity scaled to the 5-minute
// window. Per-client limits need trusted proxy IP headers.
export const PDS_SYNC_ANONYMOUS_RATE_LIMIT = 15_000
export const PDS_SYNC_BLOB_ANONYMOUS_RATE_LIMIT = 30_000
export const PDS_REPO_READ_ANONYMOUS_RATE_LIMIT = 30_000

// resolveHandle's lookups at the AppView: a smaller per-address budget spent
// on top of the public read limit, so anonymous callers cannot turn this
// server into an AppView client at the public-read rate.
export const PDS_RESOLVE_HANDLE_FORWARD_LIMIT = 300
export const PDS_RESOLVE_HANDLE_FORWARD_ANONYMOUS_LIMIT = 1_500
export const PDS_RESOLVE_HANDLE_FORWARD_WINDOW_MS = 5 * 60_000

export type PdsRateLimitBucket = 'sync' | 'blob' | 'repo' | 'getRepo'

const ANONYMOUS_RATE_LIMIT_BY_BUCKET: Record<PdsRateLimitBucket, number> = {
  sync: PDS_SYNC_ANONYMOUS_RATE_LIMIT,
  blob: PDS_SYNC_BLOB_ANONYMOUS_RATE_LIMIT,
  repo: PDS_REPO_READ_ANONYMOUS_RATE_LIMIT,
  // Without a client key getRepo stays on the sync breaker it always shared.
  getRepo: PDS_SYNC_ANONYMOUS_RATE_LIMIT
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
 * Spends one of the request client's resolveHandle AppView lookups, keyed as
 * the public reads are (`getPdsClientRateLimitKey`), with one shared bucket
 * when there is no trusted client address.
 */
export type PdsRateLimitResult = RateLimitConsumeResult & {
  reportable: boolean
}

export const consumePdsResolveHandleForwardLimit = async (
  database: Database,
  req: NextRequest | Request
): Promise<PdsRateLimitResult> => {
  const clientKey = getPdsClientRateLimitKey(req)
  const result = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-resolve-forward:${clientKey ? digestClientKey(clientKey) : 'anonymous'}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: clientKey
      ? PDS_RESOLVE_HANDLE_FORWARD_LIMIT
      : PDS_RESOLVE_HANDLE_FORWARD_ANONYMOUS_LIMIT,
    windowMs: PDS_RESOLVE_HANDLE_FORWARD_WINDOW_MS
  })
  return { ...result, reportable: Boolean(clientKey) }
}

/**
 * Database-backed rate limit for PDS `com.atproto.sync.*`,
 * `com.atproto.sync.getBlob`, `com.atproto.repo.*` read endpoints and the
 * firehose upgrade.
 *
 * Keyed per client on `getPdsClientRateLimitKey`: the gateway's client IP, or
 * `getTrustedClientRateLimitKey` (requires
 * `ACTIVITIES_TRUST_PROXY_IP_HEADERS=true` — operators should also pin
 * `ACTIVITIES_TRUST_PROXY_IP_HEADER` to their proxy's header so spoofable
 * headers are never trusted). Every bucket but `getRepo` shares one per-client
 * bucket (`pds-read:<digest>`); `getRepo` has its own (`pds-get-repo:<digest>`)
 * and does not consume the shared one. When no trusted client key is available,
 * falls back to a coarse shared bucket per endpoint group
 * (`pds:<bucket>:anonymous`) with a higher limit instead of skipping rate
 * limiting altogether.
 */
export const checkPdsSyncRateLimit = async (
  database: Database,
  req: NextRequest | Request,
  bucket: PdsRateLimitBucket
): Promise<PdsRateLimitResult> => {
  const clientKey = getPdsClientRateLimitKey(req)
  if (!clientKey && !warnedNoClientKey) {
    warnedNoClientKey = true
    logger.warn({
      message:
        'Bluesky PDS reads have no trusted client IP, so only a shared circuit breaker limits them; set ACTIVITIES_TRUST_PROXY_IP_HEADERS and ACTIVITIES_TRUST_PROXY_IP_HEADER'
    })
  }
  const isGetRepo = bucket === 'getRepo'
  const limit = clientKey
    ? isGetRepo
      ? PDS_GET_REPO_RATE_LIMIT
      : PDS_PUBLIC_READ_RATE_LIMIT
    : ANONYMOUS_RATE_LIMIT_BY_BUCKET[bucket]
  const key = clientKey
    ? `${APP_RATE_LIMIT_KEY_PREFIX}${isGetRepo ? 'pds-get-repo' : 'pds-read'}:${digestClientKey(clientKey)}`
    : `${APP_RATE_LIMIT_KEY_PREFIX}pds:${isGetRepo ? 'sync' : bucket}:anonymous`

  const result = await database.consumeRateLimit({
    key,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit,
    windowMs: PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS
  })
  return { ...result, reportable: Boolean(clientKey) }
}

const DAY_MS = 24 * 60 * 60 * 1000

// Each one but `consent` and `spacesKeyReview`, which only reads, submits a PLC
// operation for the actor's DID, so the directory sees every one of them: a
// day's budget per actor, or per DID for the Spaces key.
export const HOSTED_BLUESKY_RATE_LIMITS = {
  create: 3,
  handle: 10,
  recovery: 10,
  move: 3,
  consent: 30,
  spacesKey: 5,
  spacesKeyReview: 50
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
  actorIdOrDid: string,
  action: HostedBlueskyRateLimitAction
): Promise<void> => {
  const result = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-hosted-${action}:${digestClientKey(actorIdOrDid)}`,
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
 * client IP from `getPdsClientRateLimitKey` (or, without one, a shared bucket
 * per domain). Answers it with the client key the account limits are scoped to.
 */
export const consumePdsLoginClientLimit = async (
  database: Database,
  req: NextRequest | Request,
  domain: string
): Promise<PdsRateLimitResult & { clientKey: string | null }> => {
  const clientKey = getPdsClientRateLimitKey(req) ?? null
  if (!clientKey && !warnedNoLoginClientKey) {
    warnedNoLoginClientKey = true
    logger.warn({
      message:
        'Bluesky app sign-in has no trusted client IP, so only shared per-domain limits apply; put the app behind the PDS gateway, or set ACTIVITIES_TRUST_PROXY_IP_HEADERS and pin ACTIVITIES_TRUST_PROXY_IP_HEADER'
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
  return { ...ip, clientKey, reportable: clientKey !== null }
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
): Promise<PdsRateLimitResult> => {
  const scoped = scopedAccountKey(key)
  const reportable = key.clientKey !== null
  const attempts = await database.consumeRateLimit({
    key: pdsLoginKey('id', scoped),
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_LOGIN_IDENTIFIER_LIMIT,
    windowMs: PDS_LOGIN_WINDOW_MS
  })
  if (!attempts.allowed) return { ...attempts, reportable }
  const failures = await database.checkRateLimit({
    key: pdsLoginKey('fail', scoped),
    limit: PDS_LOGIN_FAILURE_LIMIT,
    windowMs: PDS_LOGIN_FAILURE_WINDOW_MS
  })
  if (!failures.allowed) return { ...failures, reportable }
  if (!key.clientKey) return { ...attempts, reportable: false }
  const accountFailures = await database.checkRateLimit({
    key: pdsLoginKey('fail-all', key.accountKey),
    limit: PDS_LOGIN_ACCOUNT_FAILURE_LIMIT,
    windowMs: PDS_LOGIN_FAILURE_WINDOW_MS
  })
  return accountFailures.allowed
    ? { ...attempts, reportable: true }
    : { ...accountFailures, reportable: false }
}

/**
 * Counts one bcrypt against the domain's budget: call it only for a sign-in
 * that will hash (a well-formed app password that passed the client and
 * account limits), so malformed or refused requests never spend it.
 */
export const consumePdsLoginBcryptBudget = async (
  database: Database,
  domain: string
): Promise<PdsRateLimitResult> => ({
  ...(await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-global:${domain}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_LOGIN_GLOBAL_LIMIT,
    windowMs: PDS_LOGIN_WINDOW_MS
  })),
  reportable: false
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

// atproto OAuth protocol endpoints (PAR, token, revoke): per client IP and per
// domain, as the sign-in limits are, so a flood costs counter updates only.
export const PDS_OAUTH_CLIENT_LIMIT = 60
export const PDS_OAUTH_DOMAIN_LIMIT = 3000
export const PDS_OAUTH_WINDOW_MS = 5 * 60_000

/** Spends one OAuth endpoint call for the client and, when asked, the domain. */
export const consumePdsOAuthRateLimit = async (
  database: Database,
  req: NextRequest | Request,
  domain: string,
  { domainWide = true }: { domainWide?: boolean } = {}
): Promise<PdsRateLimitResult> => {
  const clientKey = getPdsClientRateLimitKey(req)
  const client = await database.consumeRateLimit({
    key: clientKey
      ? `${APP_RATE_LIMIT_KEY_PREFIX}pds-oauth-client:${digestClientKey(clientKey)}`
      : `${APP_RATE_LIMIT_KEY_PREFIX}pds-oauth-client:anonymous:${domain}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: clientKey ? PDS_OAUTH_CLIENT_LIMIT : PDS_OAUTH_DOMAIN_LIMIT,
    windowMs: PDS_OAUTH_WINDOW_MS
  })
  if (!client.allowed) return { ...client, reportable: Boolean(clientKey) }
  // Only PAR spends the domain-wide bucket: token refreshes and revocations
  // must not drain it.
  if (!domainWide) return { ...client, reportable: Boolean(clientKey) }
  const domainLimit = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-oauth-domain:${domain}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_OAUTH_DOMAIN_LIMIT,
    windowMs: PDS_OAUTH_WINDOW_MS
  })
  return { ...domainLimit, reportable: false }
}

// Signed-in Bluesky app calls a PDS forwards to another service (AppView,
// chat, moderation): per account, so one session cannot spend the server's
// outbound budget, and checked before any upstream request.
export const PDS_PROXY_RATE_LIMIT = 3000
export const PDS_PROXY_RATE_LIMIT_WINDOW_MS = 5 * 60_000

/** Consumes one proxied call for the signed-in account `did`. */
export const consumePdsProxyRateLimit = async (
  database: Database,
  did: string
): Promise<PdsRateLimitResult> => ({
  ...(await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-proxy:${digestClientKey(did)}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_PROXY_RATE_LIMIT,
    windowMs: PDS_PROXY_RATE_LIMIT_WINDOW_MS
  })),
  reportable: true
})

// Reading the address of a labeler or feed generator an app names asks the
// PLC directory or the service's own host. Counted per account on top of the
// proxy budget, and only when the address is not remembered, so one account
// cannot get this server throttled by the directory.
export const PDS_OUTSIDE_LOOKUP_RATE_LIMIT = 60

/** Consumes one address lookup for the signed-in account `did`. */
export const consumePdsOutsideLookupRateLimit = async (
  database: Database,
  did: string
): Promise<PdsRateLimitResult> => ({
  ...(await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-outside-lookup:${digestClientKey(did)}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_OUTSIDE_LOOKUP_RATE_LIMIT,
    windowMs: PDS_PROXY_RATE_LIMIT_WINDOW_MS
  })),
  reportable: true
})

/**
 * Consumes one handle lookup of the sign-in screen for the signed-in account
 * `did`: as many as `consumePdsOutsideLookupRateLimit` allows, in a bucket of
 * its own, so opening the screen stops no app's calls or write notices.
 */
export const consumePdsConsentLookupRateLimit = async (
  database: Database,
  did: string
): Promise<PdsRateLimitResult> => ({
  ...(await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-consent-lookup:${digestClientKey(did)}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_OUTSIDE_LOOKUP_RATE_LIMIT,
    windowMs: PDS_PROXY_RATE_LIMIT_WINDOW_MS
  })),
  reportable: true
})

// Repo writes and uploads from a signed-in Bluesky app, per account, as the
// reference PDS counts them: a create costs 3 points, an update 2 and a delete
// 1 (applyWrites adds its writes up), checked before any work.
export const PDS_WRITE_POINTS = { create: 3, update: 2, delete: 1 } as const
export const PDS_WRITE_POINTS_PER_HOUR = 5_000
export const PDS_WRITE_POINTS_PER_DAY = 35_000
export const PDS_BLOB_UPLOADS_PER_HOUR = 100
export const PDS_BLOB_UPLOADS_PER_DAY = 500

const HOUR_MS = 60 * 60 * 1000

type RateLimitWindow = { limit: number; windowMs: number; name: string }

// Spends `cost` against each window in turn and answers the first refusal, or
// the tightest window's status when all pass.
const consumeWindows = async (
  database: Database,
  bucket: string,
  did: string,
  cost: number,
  windows: readonly [RateLimitWindow, ...RateLimitWindow[]]
): Promise<PdsRateLimitResult> => {
  let tightest: RateLimitConsumeResult | null = null
  for (const { limit, windowMs, name } of windows) {
    const result = await database.consumeRateLimit({
      key: `${APP_RATE_LIMIT_KEY_PREFIX}${bucket}-${name}:${digestClientKey(did)}`,
      keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
      limit,
      windowMs,
      cost
    })
    if (!result.allowed) return { ...result, reportable: true }
    if (!tightest || result.remaining < tightest.remaining) tightest = result
  }
  if (!tightest) {
    throw new Error(`consumeWindows(${bucket}) requires at least one window`)
  }
  return { ...tightest, reportable: true }
}

const HOUR_WINDOW = { name: 'hour', windowMs: HOUR_MS }

type SharedBudget = {
  bucket: string
  id: string
  limit: number
  /** An hour, unless this or the call says otherwise. */
  window?: { name: string; windowMs: number }
  /**
   * Whether it is the caller's own, which may see its numbers: not when others
   * spend it too.
   */
  reportable?: boolean
  /** What this call takes of it, when not what it takes of the others. */
  cost?: number
}

const toSharedWindow = ({
  bucket,
  id,
  limit,
  window = HOUR_WINDOW,
  reportable = true
}: SharedBudget) => ({
  params: {
    key: `${APP_RATE_LIMIT_KEY_PREFIX}${bucket}-${window.name}:${digestClientKey(id)}`,
    limit,
    windowMs: window.windowMs
  },
  // Nor when such a budget will be whole again: its window's length instead.
  toResult: (result: RateLimitConsumeResult): PdsRateLimitResult => ({
    ...result,
    ...(reportable || result.allowed
      ? {}
      : { retryAfterSeconds: Math.ceil(window.windowMs / 1000) }),
    reportable
  })
})

// Asks each budget whether it can pay its cost, spending nothing: the first
// refusal, or null. The most shared one is given first and asked last, so a
// caller past its own share is told of that.
const askSharedBudgets = async (
  database: Database,
  budgets: readonly SharedBudget[]
): Promise<PdsRateLimitResult | null> => {
  for (const budget of budgets.toReversed()) {
    const { params, toResult } = toSharedWindow(budget)
    const { cost = 1 } = budget
    const left = await database.checkRateLimit(params)
    if (left.remaining < cost) {
      return toResult({
        ...left,
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          left.resetAt - Math.floor(Date.now() / 1000)
        )
      })
    }
  }
  return null
}

// Spends `cost` of each budget, the most shared one given first, or of none
// when one of them cannot pay: they are all asked before any is spent, so a
// caller refused by a shared one loses none of its own share, and one past its
// share takes nothing from the others'. Answers the refusal, or the tightest
// budget's status.
const consumeSharedBudgets = async (
  database: Database,
  budgets: readonly SharedBudget[],
  { cost = 1, window = HOUR_WINDOW } = {}
): Promise<PdsRateLimitResult> => {
  const priced = budgets.map((budget) => ({ window, cost, ...budget }))
  const refusal = await askSharedBudgets(database, priced)
  if (refusal) return refusal
  const spent: PdsRateLimitResult[] = []
  for (const budget of priced.toReversed()) {
    const { params, toResult } = toSharedWindow(budget)
    const result = toResult(
      await database.consumeRateLimit({
        ...params,
        keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
        cost: budget.cost
      })
    )
    // Another call took the rest since it was asked.
    if (!result.allowed) return result
    spent.push(result)
  }
  return spent.reduce((a, b) => (b.remaining < a.remaining ? b : a))
}

/** Spends `points` of the account's hourly and daily write budget. */
export const consumePdsWriteRateLimit = (
  database: Database,
  did: string,
  points: number
): Promise<PdsRateLimitResult> =>
  consumeWindows(database, 'pds-write', did, points, [
    { name: 'hour', limit: PDS_WRITE_POINTS_PER_HOUR, windowMs: HOUR_MS },
    { name: 'day', limit: PDS_WRITE_POINTS_PER_DAY, windowMs: DAY_MS }
  ])

/**
 * Spends `points` of the account's hourly and daily atproto Spaces write
 * budget, a bucket of its own as the reference PDS's `space-write-*` limits
 * are, at the same prices and caps as `consumePdsWriteRateLimit`. A call that
 * does not fit costs nothing: one can ask for a thousand points at once.
 */
export const consumePdsSpaceWriteRateLimit = (
  database: Database,
  did: string,
  points: number
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(
    database,
    [
      {
        bucket: 'pds-space-write',
        id: did,
        limit: PDS_WRITE_POINTS_PER_DAY,
        window: { name: 'day', windowMs: DAY_MS }
      },
      { bucket: 'pds-space-write', id: did, limit: PDS_WRITE_POINTS_PER_HOUR }
    ],
    { cost: points }
  )

// What an account's own sessions read of its spaces, as many calls as one
// address may make of the public reads.
export const PDS_SPACE_READ_LIMIT = PDS_PUBLIC_READ_RATE_LIMIT

/** Consumes one Spaces read by a session of the account `did`. */
export const consumePdsSpaceReadRateLimit = (
  database: Database,
  did: string
): Promise<PdsRateLimitResult> =>
  consumeWindows(database, 'pds-space-read', did, 1, [
    {
      name: '5min',
      limit: PDS_SPACE_READ_LIMIT,
      windowMs: PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS
    }
  ])

// Taking access away (members, a writer, a policy that lets fewer in, or the
// whole space) has a budget of its own, so that an app that spent the account's
// write points cannot keep anyone in: twice a full member list.
export const PDS_SPACE_MEMBER_REMOVALS_PER_HOUR = 2_000

/** Spends `members` whose access the account `did` takes away. */
export const consumePdsSpaceMemberRemovalRateLimit = (
  database: Database,
  did: string,
  members: number
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(
    database,
    [
      {
        bucket: 'pds-space-member-removal',
        id: did,
        limit: PDS_SPACE_MEMBER_REMOVALS_PER_HOUR
      }
    ],
    { cost: members }
  )

const FIVE_MINUTES = { name: '5min', windowMs: 5 * 60_000 }

// Checking what a stranger signed for a Spaces call may ask the PLC directory,
// a did:web's own host or an app's site for its key. The caller names that DID
// or app, and is not known until it is checked: counted per client address (or
// all of them together when there is none) and per account the call is about,
// only when the key is not remembered. The host asked has a cap of its own over
// every account, so no call can aim this server at one, and each client address
// a fifth of it, so none can use a host up for the others. The PLC directory is
// configured, not named by the caller, and has none.
export const PDS_SPACE_LOOKUP_LIMIT = 300
export const PDS_SPACE_LOOKUP_ANONYMOUS_LIMIT = 1_500
export const PDS_SPACE_LOOKUPS_PER_ACCOUNT = 1_500
export const PDS_SPACE_LOOKUPS_PER_HOST = 300
export const PDS_SPACE_LOOKUPS_PER_HOST_AND_CLIENT = 60

/** Where a key is looked up: a host name, or the PLC directory. */
export type PdsSpaceLookupHost = { host: string } | 'plcDirectory'

// What a lookup at `hosts` spends, `about` an account when it is the first call
// of one. The caller's own budgets come last, so that they are asked first.
const lookupBudgets = (
  req: NextRequest | Request,
  hosts: PdsSpaceLookupHost[],
  about?: string
): SharedBudget[] => {
  const clientKey = getPdsClientRateLimitKey(req)
  const names = hosts.flatMap((at) =>
    at === 'plcDirectory' ? [] : [at.host.toLowerCase()]
  )
  const window = FIVE_MINUTES
  return [
    ...names.map((host) => ({
      bucket: 'pds-space-lookup-host',
      id: host,
      limit: PDS_SPACE_LOOKUPS_PER_HOST,
      window,
      reportable: false
    })),
    ...(about === undefined
      ? []
      : [
          {
            bucket: 'pds-space-lookup-account',
            id: about,
            limit: PDS_SPACE_LOOKUPS_PER_ACCOUNT,
            window,
            reportable: false
          }
        ]),
    // Without addresses there is nobody to share a host between.
    ...(clientKey === undefined ? [] : names).map((host) => ({
      bucket: 'pds-space-lookup-host-client',
      id: `${host} ${clientKey}`,
      limit: PDS_SPACE_LOOKUPS_PER_HOST_AND_CLIENT,
      window
    })),
    ...(about === undefined
      ? []
      : [
          {
            bucket: 'pds-space-lookup-client',
            id: clientKey ?? 'anonymous',
            limit: clientKey
              ? PDS_SPACE_LOOKUP_LIMIT
              : PDS_SPACE_LOOKUP_ANONYMOUS_LIMIT,
            window,
            reportable: Boolean(clientKey)
          }
        ])
  ]
}

/**
 * Spends one key lookup `at` a host, of the request's client, about `did`. A
 * refusal is `reportable` when the client's own budgets are what is spent.
 */
export const consumePdsSpaceLookupRateLimit = (
  database: Database,
  req: NextRequest | Request,
  did: string,
  at: PdsSpaceLookupHost
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(database, lookupBudgets(req, [at], did))

/**
 * The refusal a lookup at `hosts` would be answered, spending nothing: for a
 * call refused with a remembered key, which must read as one refused for want
 * of a lookup does, or it would tell that the key is remembered.
 */
export const checkPdsSpaceLookupRateLimit = (
  database: Database,
  req: NextRequest | Request,
  did: string,
  hosts: PdsSpaceLookupHost[]
): Promise<PdsRateLimitResult | null> =>
  askSharedBudgets(database, lookupBudgets(req, hosts, did))

/** Spends one more call of a lookup, to another host than its first. */
export const consumePdsSpaceLookupHostRateLimit = (
  database: Database,
  req: NextRequest | Request,
  at: { host: string }
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(database, lookupBudgets(req, [at]))

export const PDS_SPACE_TOKEN_LIMIT = 300
export const PDS_SPACE_TOKEN_WINDOW_MS = 5 * 60_000

/** Spends one Spaces delegation token of the account. */
export const consumePdsSpaceTokenRateLimit = (
  database: Database,
  did: string
): Promise<PdsRateLimitResult> =>
  consumeWindows(database, 'pds-space-token', did, 1, [
    {
      name: '5min',
      limit: PDS_SPACE_TOKEN_LIMIT,
      windowMs: PDS_SPACE_TOKEN_WINDOW_MS
    }
  ])

// `authorizeSpaceSync` has no session: it is counted per client address before
// anything is read, with a shared circuit breaker when there is no address.
// Only an authorised call spends its space's own budget, so nobody else can
// use it up. A sync service asks for each space about every 10 minutes.
export const PDS_SPACE_SYNC_CLIENT_LIMIT = 1_000
export const PDS_SPACE_SYNC_ANONYMOUS_LIMIT = 5_000
export const PDS_SPACE_SYNC_SPACE_LIMIT = 300
export const PDS_SPACE_SYNC_WINDOW_MS = 5 * 60_000

/** Spends one `authorizeSpaceSync` call of the request's client. */
export const consumePdsSpaceSyncClientLimit = async (
  database: Database,
  req: NextRequest | Request
): Promise<PdsRateLimitResult> => {
  const clientKey = getPdsClientRateLimitKey(req)
  const result = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-space-sync-client:${clientKey ? digestClientKey(clientKey) : 'anonymous'}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: clientKey
      ? PDS_SPACE_SYNC_CLIENT_LIMIT
      : PDS_SPACE_SYNC_ANONYMOUS_LIMIT,
    windowMs: PDS_SPACE_SYNC_WINDOW_MS
  })
  return { ...result, reportable: Boolean(clientKey) }
}

/**
 * Whom a space's budgets count an authorised caller as: null for its authority,
 * whom only the space's own limits hold; a member's DID; `strangers` for
 * everyone a public policy lets in, together, since a DID costs nothing. All
 * but the authority also share less than the whole, so some is always left for
 * the authority's own apps.
 */
export type PdsSpaceShare = string | null
export const PDS_SPACE_STRANGERS = 'strangers'

const sharesOf = (
  share: PdsSpaceShare,
  bucket: string,
  id: string,
  { others, each }: { others: number; each: number }
): SharedBudget[] =>
  share === null
    ? []
    : [
        { bucket: `${bucket}-others`, id, limit: others },
        { bucket: `${bucket}-share`, id: `${id} ${share}`, limit: each }
      ]

export const PDS_SPACE_SYNC_OTHERS_LIMIT = 240
export const PDS_SPACE_SYNC_SHARE_LIMIT = 60

/** Spends one authorised `authorizeSpaceSync` of `space`. */
export const consumePdsSpaceSyncRateLimit = (
  database: Database,
  { space, share }: { space: string; share: PdsSpaceShare }
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(
    database,
    [
      {
        bucket: 'pds-space-sync',
        id: space,
        limit: PDS_SPACE_SYNC_SPACE_LIMIT
      },
      ...sharesOf(share, 'pds-space-sync', space, {
        others: PDS_SPACE_SYNC_OTHERS_LIMIT,
        each: PDS_SPACE_SYNC_SHARE_LIMIT
      })
    ],
    { window: FIVE_MINUTES }
  )

// A registration lapses with its credential after 10 minutes, so a share that
// may register or renew this many in 10 minutes never has more than twice as
// many live: a quarter of a space's `MAX_PDS_SPACE_REGISTRATIONS`.
export const PDS_SPACE_REGISTRATIONS_PER_SHARE = 25

/** Spends one registration, or renewal, of a caller that is not the authority. */
export const consumePdsSpaceRegistrationRateLimit = (
  database: Database,
  { space, share }: { space: string; share: string }
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(
    database,
    [
      {
        bucket: 'pds-space-register-share',
        id: `${space} ${share}`,
        limit: PDS_SPACE_REGISTRATIONS_PER_SHARE
      }
    ],
    { window: { name: '10min', windowMs: 10 * 60_000 } }
  )

// Which account registered an endpoint and token for a space, kept for a day as
// a row of this store: the registration itself names no account.
const registrantKey = ({
  spaceId,
  endpoint,
  token,
  did = PDS_SPACE_STRANGERS
}: PdsSpaceRegistrant) =>
  `${APP_RATE_LIMIT_KEY_PREFIX}pds-space-registrant:${digestClientKey(`${spaceId}\n${endpoint}\n${token}\n${did}`)}`

type PdsSpaceRegistrant = {
  spaceId: number
  endpoint: string
  token: string
  /** Absent for a request that named no account. */
  did: string | undefined
}

export const rememberPdsSpaceRegistrant = async (
  database: Database,
  registrant: PdsSpaceRegistrant
): Promise<void> => {
  await database.consumeRateLimit({
    key: registrantKey(registrant),
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: 1,
    windowMs: DAY_MS
  })
}

export const isPdsSpaceRegistrant = async (
  database: Database,
  registrant: PdsSpaceRegistrant
): Promise<boolean> =>
  !(await database.checkRateLimit({ key: registrantKey(registrant), limit: 1 }))
    .allowed

// Asking a managed space's app about an account: this server calls an address
// the space's owner chose, each time someone who is not the authority asks to
// read or says it wrote. An account the app let in within the last day or two
// spends a share of its own. All others share one part, and each client address
// (when there is one) a part of that, so strangers cannot keep out those the
// app knows, nor call it much through this server. They spend it for a space
// that has no app, or that is not there, too: a refusal for want of it then
// says nothing about the space.
export const PDS_SPACE_CHECKS_PER_AUTHORITY = 6_000
export const PDS_SPACE_CHECKS_PER_SPACE = 3_000
export const PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_AUTHORITY = 2_000
export const PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_SPACE = 1_000
export const PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_CLIENT = 200
export const PDS_SPACE_CHECKS_PER_ACCOUNT_AND_AUTHORITY = 1_000
export const PDS_SPACE_CHECKS_PER_ACCOUNT_AND_SPACE = 300
// Over every authority, so that none can aim this server at a host.
export const PDS_SPACE_CHECKS_PER_HOST = 10_000
export const PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_HOST = 5_000

type PdsSpaceAccount = { space: string; did: string }

// Whom a space's app let in, one row a day: today's or yesterday's counts, so
// an account that comes back each day never stops being known.
const letInKeys = ({ space, did }: PdsSpaceAccount): string[] => {
  const today = Math.floor(Date.now() / DAY_MS)
  return [today, today - 1].map(
    (day) =>
      `${APP_RATE_LIMIT_KEY_PREFIX}pds-space-let-in:${digestClientKey(`${space}\n${did}\n${day}`)}`
  )
}

/** Keeps in mind whether the space's app let the account in, or refused it. */
export const rememberPdsSpaceLetIn = async (
  database: Database,
  account: PdsSpaceAccount,
  isLetIn: boolean
): Promise<void> => {
  const keys = letInKeys(account)
  if (isLetIn) {
    await database.consumeRateLimit({
      key: keys[0],
      keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
      limit: 1,
      windowMs: 2 * DAY_MS
    })
    return
  }
  for (const keyPrefix of keys) await database.deleteRateLimits({ keyPrefix })
}

/** Whether the space's app lately let the account in. */
export const isPdsSpaceLetIn = async (
  database: Database,
  account: PdsSpaceAccount
): Promise<boolean> => {
  for (const key of letInKeys(account)) {
    if (!(await database.checkRateLimit({ key, limit: 1 })).allowed) return true
  }
  return false
}

/**
 * Spends one check of `space` for `knownDid`, an account its app let in, or for
 * the client of `req` when it is null (none for a job).
 */
export const consumePdsSpaceCheckRateLimit = (
  database: Database,
  req: NextRequest | Request | null,
  {
    authority,
    space,
    knownDid
  }: { authority: string; space: string; knownDid: string | null }
): Promise<PdsRateLimitResult> => {
  const clientKey = req ? getPdsClientRateLimitKey(req) : undefined
  const reportable = false
  return consumeSharedBudgets(database, [
    {
      bucket: 'pds-space-check-authority',
      id: authority,
      limit: PDS_SPACE_CHECKS_PER_AUTHORITY,
      reportable
    },
    {
      bucket: 'pds-space-check-space',
      id: space,
      limit: PDS_SPACE_CHECKS_PER_SPACE,
      reportable
    },
    ...(knownDid !== null
      ? [
          {
            bucket: 'pds-space-check-authority-share',
            id: `${authority} ${knownDid}`,
            limit: PDS_SPACE_CHECKS_PER_ACCOUNT_AND_AUTHORITY
          },
          {
            bucket: 'pds-space-check-space-share',
            id: `${space} ${knownDid}`,
            limit: PDS_SPACE_CHECKS_PER_ACCOUNT_AND_SPACE
          }
        ]
      : [
          {
            bucket: 'pds-space-check-authority-unknown',
            id: authority,
            limit: PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_AUTHORITY,
            reportable
          },
          {
            bucket: 'pds-space-check-space-unknown',
            id: space,
            limit: PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_SPACE,
            reportable
          },
          ...(clientKey === undefined
            ? []
            : [
                {
                  bucket: 'pds-space-check-client',
                  id: `${authority} ${clientKey}`,
                  limit: PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_CLIENT
                }
              ])
        ])
  ])
}

/**
 * Spends one call to `host` for a check: to the app itself, or to the host that
 * serves its DID document.
 */
export const consumePdsSpaceCheckHostRateLimit = (
  database: Database,
  { host, isKnown }: { host: string; isKnown: boolean }
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(database, [
    {
      bucket: 'pds-space-check-host',
      id: host,
      limit: PDS_SPACE_CHECKS_PER_HOST,
      reportable: false
    },
    ...(isKnown
      ? []
      : [
          {
            bucket: 'pds-space-check-host-unknown',
            id: host,
            limit: PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_HOST,
            reportable: false
          }
        ])
  ])

// A new notification endpoint is called once to confirm it, at an address the
// caller chose: counted per space authority, and per host over every
// authority, so this server cannot be made to flood anyone. One space may use
// no more than its share of its authority's, and those its policy lets in no
// more than theirs of either.
export const PDS_SPACE_CONFIRMATIONS_PER_SPACE = 20
export const PDS_SPACE_CONFIRMATIONS_PER_AUTHORITY = 60
export const PDS_SPACE_CONFIRMATIONS_PER_HOST = 300
export const PDS_SPACE_CONFIRMATIONS_FOR_OTHERS = 15
export const PDS_SPACE_CONFIRMATIONS_PER_SHARE = 5
export const PDS_SPACE_CONFIRMATIONS_PER_SPACE_AND_HOST = 10
export const PDS_SPACE_CONFIRMATIONS_FOR_OTHERS_PER_AUTHORITY = 40

/** Spends one confirmation call for `authority`'s `space` to `origin`. */
export const consumePdsSpaceConfirmationRateLimit = (
  database: Database,
  {
    authority,
    space,
    origin,
    share
  }: {
    authority: string
    space: string
    origin: string
    share: PdsSpaceShare
  }
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(database, [
    {
      bucket: 'pds-space-confirm-host',
      id: origin,
      limit: PDS_SPACE_CONFIRMATIONS_PER_HOST
    },
    {
      bucket: 'pds-space-confirm-authority',
      id: authority,
      limit: PDS_SPACE_CONFIRMATIONS_PER_AUTHORITY
    },
    {
      bucket: 'pds-space-confirm-space',
      id: space,
      limit: PDS_SPACE_CONFIRMATIONS_PER_SPACE
    },
    ...(share === null
      ? []
      : [
          {
            bucket: 'pds-space-confirm-authority-others',
            id: authority,
            limit: PDS_SPACE_CONFIRMATIONS_FOR_OTHERS_PER_AUTHORITY
          },
          {
            bucket: 'pds-space-confirm-space-host',
            id: `${space} ${origin}`,
            limit: PDS_SPACE_CONFIRMATIONS_PER_SPACE_AND_HOST
          },
          ...sharesOf(share, 'pds-space-confirm-space', space, {
            others: PDS_SPACE_CONFIRMATIONS_FOR_OTHERS,
            each: PDS_SPACE_CONFIRMATIONS_PER_SHARE
          })
        ])
  ])

// What registered endpoints are sent, updates and notices alike, counted the
// same way: per host over every authority, one authority's share of a host, and
// one authority's calls to every host, since names under one domain cost
// nothing, with one space's share of those. Each write of a busy space goes to
// each of its sync services.
//
// Of the last three, all but what the authority does itself (its own writes,
// those it removes and the space's deletion) leave it a quarter. Of the rest,
// each writer (strangers together as one) has a share for the updates it causes,
// and so do the space's expiry notices: `each` counts an update once, however
// many hosts and registrations it goes to, so that those others made do not use
// up a writer's share, and `calls` holds what it causes to half of the rest. So
// no writer can keep the others' updates from the sync services, however many
// it registers.
export const PDS_SPACE_SYNCER_CALLS_PER_HOST = 10_000
export const PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY = 10_000
export const PDS_SPACE_SYNCER_CALLS_PER_SPACE = 4_000
export const PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST = 2_000
export const PDS_SPACE_SYNCER_SHARES = {
  authority: { others: 7_500, calls: 3_750, each: 1_500 },
  space: { others: 3_000, calls: 1_500, each: 600 },
  authorityAndHost: { others: 1_500, calls: 750, each: 500 }
} as const
/** The share of a space's expiry notices, which nobody's write causes. */
export const PDS_SPACE_EXPIRY_NOTICES = 'expiry notices'

const syncerSharesOf = (
  share: PdsSpaceShare,
  bucket: string,
  id: string,
  { others, calls, each }: { others: number; calls: number; each: number },
  isCounted = false
): SharedBudget[] =>
  share === null
    ? []
    : [
        { bucket: `${bucket}-others`, id, limit: others },
        { bucket: `${bucket}-calls`, id: `${id} ${share}`, limit: calls },
        ...(isCounted
          ? []
          : [
              {
                bucket: `${bucket}-share`,
                id: `${id} ${share}`,
                limit: each,
                cost: 1
              }
            ])
      ]

/**
 * Spends one update's `calls` to `origin` about `authority`'s `space`, caused
 * by `share`, or none of them. `isCounted` once the update was paid for with
 * its calls to another host: it is then one update less of `share`'s already.
 */
export const consumePdsSpaceSyncerCallRateLimit = (
  database: Database,
  {
    authority,
    space,
    origin,
    share,
    calls,
    isCounted
  }: {
    authority: string
    space: string
    origin: string
    share: PdsSpaceShare
    calls: number
    isCounted: boolean
  }
): Promise<PdsRateLimitResult> => {
  const authorityAndHost = `${authority} ${origin}`
  const shares = PDS_SPACE_SYNCER_SHARES
  return consumeSharedBudgets(
    database,
    [
      {
        bucket: 'pds-space-syncer-host',
        id: origin,
        limit: PDS_SPACE_SYNCER_CALLS_PER_HOST
      },
      {
        bucket: 'pds-space-syncer-authority',
        id: authority,
        limit: PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY
      },
      {
        bucket: 'pds-space-syncer-space',
        id: space,
        limit: PDS_SPACE_SYNCER_CALLS_PER_SPACE
      },
      {
        bucket: 'pds-space-syncer-share',
        id: authorityAndHost,
        limit: PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST
      },
      ...syncerSharesOf(
        share,
        'pds-space-syncer-authority',
        authority,
        shares.authority,
        isCounted
      ),
      ...syncerSharesOf(
        share,
        'pds-space-syncer-space',
        space,
        shares.space,
        isCounted
      ),
      ...syncerSharesOf(
        share,
        'pds-space-syncer-authority-host',
        authorityAndHost,
        shares.authorityAndHost
      )
    ],
    { cost: calls }
  )
}

// The reference PDS's limits on `notifyCredentialsRevoked`, per issuer: any
// DID can be the authority of its own spaces, and a call writes up to 100 rows.
export const PDS_SPACE_REVOCATIONS_PER_HOUR = 1_500
export const PDS_SPACE_REVOCATIONS_PER_DAY = 10_000

/** Spends one revocation notice of the space authority `iss`. */
export const consumePdsSpaceRevocationRateLimit = (
  database: Database,
  iss: string
): Promise<PdsRateLimitResult> =>
  consumeWindows(database, 'pds-space-notify-revoked', iss, 1, [
    {
      name: 'hour',
      limit: PDS_SPACE_REVOCATIONS_PER_HOUR,
      windowMs: HOUR_MS
    },
    { name: 'day', limit: PDS_SPACE_REVOCATIONS_PER_DAY, windowMs: DAY_MS }
  ])

// A notice about a space the account has no copy of is stored too, and any DID
// can send one: what they may add for one account is counted over all of them.
// One sender may use no more than its share, so it cannot spend the others'.
export const PDS_SPACE_UNHELD_REVOCATIONS_PER_HOUR = 300
export const PDS_SPACE_UNHELD_REVOCATIONS_PER_ISSUER = 60

/** Spends one notice from `iss` to `did` about a space it holds no copy of. */
export const consumePdsSpaceUnheldRevocationRateLimit = (
  database: Database,
  { iss, did }: { iss: string; did: string }
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(database, [
    {
      bucket: 'pds-space-notify-revoked-unheld',
      id: did,
      limit: PDS_SPACE_UNHELD_REVOCATIONS_PER_HOUR
    },
    {
      bucket: 'pds-space-notify-revoked-unheld-issuer',
      id: `${iss} ${did}`,
      limit: PDS_SPACE_UNHELD_REVOCATIONS_PER_ISSUER
    }
  ])

// The reference PDS's limits on `notifyRepoUpdate`, per writer. This server
// holds its own accounts to the same before it calls another one.
export const PDS_SPACE_REPO_UPDATES_PER_HOUR = 1_500
export const PDS_SPACE_REPO_UPDATES_PER_DAY = 10_000

const REPO_UPDATE_WINDOWS = [
  { name: 'hour', limit: PDS_SPACE_REPO_UPDATES_PER_HOUR, windowMs: HOUR_MS },
  { name: 'day', limit: PDS_SPACE_REPO_UPDATES_PER_DAY, windowMs: DAY_MS }
] as const

/** Spends one write notice this server got from the writer `iss`. */
export const consumePdsSpaceNotifyRateLimit = (
  database: Database,
  iss: string
): Promise<PdsRateLimitResult> =>
  consumeWindows(database, 'pds-space-notify', iss, 1, REPO_UPDATE_WINDOWS)

// Under a policy that lets anyone write, a writer the member list does not name
// costs nothing to make: their notices are counted over all of them, which
// bounds what they make this server store. The calls to sync services that
// follow have shares of their own (`PDS_SPACE_SYNCER_SHARES`).
export const PDS_SPACE_STRANGER_UPDATES_PER_HOUR = 300

/** Spends one write notice about `space` from a writer it does not list. */
export const consumePdsSpaceStrangerUpdateRateLimit = (
  database: Database,
  space: string
): Promise<PdsRateLimitResult> =>
  consumeSharedBudgets(database, [
    {
      bucket: 'pds-space-notify-strangers',
      id: space,
      limit: PDS_SPACE_STRANGER_UPDATES_PER_HOUR
    }
  ])

/** Spends one write notice this server sends for its account `did`. */
export const consumePdsSpaceNotifySendRateLimit = (
  database: Database,
  did: string
): Promise<PdsRateLimitResult> =>
  consumeWindows(database, 'pds-space-notify-send', did, 1, REPO_UPDATE_WINDOWS)

/** Spends one of the account's hourly and daily blob uploads. */
export const consumePdsBlobUploadRateLimit = (
  database: Database,
  did: string
): Promise<PdsRateLimitResult> =>
  consumeWindows(database, 'pds-upload', did, 1, [
    { name: 'hour', limit: PDS_BLOB_UPLOADS_PER_HOUR, windowMs: HOUR_MS },
    { name: 'day', limit: PDS_BLOB_UPLOADS_PER_DAY, windowMs: DAY_MS }
  ])

// One key per service-auth token (`iss` and `jti`) and kind of record: the
// spent jti, or its upload attempts.
const serviceAuthJtiKey = (
  kind: 'pds-service-jti' | 'pds-service-jti-tries',
  { iss, jti }: { iss: string; jti: string }
) => `${APP_RATE_LIMIT_KEY_PREFIX}${kind}:${digestClientKey(`${iss} ${jti}`)}`

/**
 * Whether a service-auth token's `jti` was already spent, without spending
 * it: a replay is refused before it costs the account anything.
 */
export const isPdsServiceAuthJtiUsed = async (
  database: Database,
  claims: { iss: string; jti: string }
): Promise<boolean> =>
  !(
    await database.checkRateLimit({
      key: serviceAuthJtiKey('pds-service-jti', claims),
      limit: 1
    })
  ).allowed

/**
 * Spends a service-auth token's `jti`; false when it was already spent, so
 * each token stores one blob.
 */
export const consumePdsServiceAuthJti = async (
  database: Database,
  { iss, jti, exp }: { iss: string; jti: string; exp: number }
): Promise<boolean> => {
  const result = await database.consumeRateLimit({
    key: serviceAuthJtiKey('pds-service-jti', { iss, jti }),
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: 1,
    // An hour past exp: the jti is spent after the blob is stored, so a request
    // accepted before exp can still be open long after it, and an expired row
    // would let a second upload spend the same token.
    windowMs: Math.max(0, exp * 1000 - Date.now()) + 60 * 60_000
  })
  return result.allowed
}

/** The most upload attempts one service-auth token may make. */
export const PDS_SERVICE_AUTH_UPLOAD_ATTEMPTS = 5

/**
 * Spends one of a service-auth token's upload attempts. The jti is spent only
 * once a blob is stored (so the video service can retry a failed upload), so
 * without this one token could repeat failing uploads and use up the
 * account's upload limits and in-flight bytes until it expires.
 */
export const consumePdsServiceAuthUploadAttempt = async (
  database: Database,
  { iss, jti, exp }: { iss: string; jti: string; exp: number }
): Promise<boolean> => {
  const result = await database.consumeRateLimit({
    key: serviceAuthJtiKey('pds-service-jti-tries', { iss, jti }),
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: PDS_SERVICE_AUTH_UPLOAD_ATTEMPTS,
    windowMs: Math.max(0, exp * 1000 - Date.now()) + 60_000
  })
  return result.allowed
}

// Service-auth calls are checked against a DID's key, so a flood of forged
// tokens costs signature checks: limited per client IP (`getPdsClientRateLimitKey`)
// before any, with a shared circuit breaker per domain when there is no address.
export const PDS_SERVICE_AUTH_CLIENT_LIMIT = 300
export const PDS_SERVICE_AUTH_ANONYMOUS_LIMIT = 30_000
export const PDS_SERVICE_AUTH_WINDOW_MS = 5 * 60_000

let warnedNoServiceAuthClientKey = false

/** Counts one service-auth token check for the request's client. */
export const consumePdsServiceAuthClientLimit = async (
  database: Database,
  req: NextRequest | Request,
  domain: string
): Promise<PdsRateLimitResult> => {
  const clientKey = getPdsClientRateLimitKey(req)
  if (!clientKey && !warnedNoServiceAuthClientKey) {
    warnedNoServiceAuthClientKey = true
    logger.warn({
      message:
        'Bluesky service-auth calls (video uploads, Spaces notices) have no trusted client IP, so only a shared per-domain circuit breaker limits their token checks; put the app behind the PDS gateway, or set ACTIVITIES_TRUST_PROXY_IP_HEADERS and pin ACTIVITIES_TRUST_PROXY_IP_HEADER'
    })
  }
  const result = await database.consumeRateLimit({
    key: clientKey
      ? `${APP_RATE_LIMIT_KEY_PREFIX}pds-service-auth:${digestClientKey(clientKey)}`
      : `${APP_RATE_LIMIT_KEY_PREFIX}pds-service-auth:anonymous:${domain}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: clientKey
      ? PDS_SERVICE_AUTH_CLIENT_LIMIT
      : PDS_SERVICE_AUTH_ANONYMOUS_LIMIT,
    windowMs: PDS_SERVICE_AUTH_WINDOW_MS
  })
  return { ...result, reportable: Boolean(clientKey) }
}
