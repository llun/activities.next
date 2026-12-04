import {
  JoseKey,
  OAuthResolverError,
  extractPdsUrl,
  isAtprotoDid
} from '@atproto/oauth-client-node'
import crypto from 'node:crypto'
import { resolveTxt } from 'node:dns/promises'

import { getConfig } from '@/lib/config'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'
import { SYNC_BLUESKY_HOME_JOB_NAME } from '@/lib/jobs/names'
import { getMovedToHost } from '@/lib/services/pds/moved'
import { getQueue } from '@/lib/services/queue'
import type { Actor } from '@/lib/types/domain/actor'
import {
  BLUESKY_APP_PASSWORD_PATTERN,
  type BlueskyAccountState,
  type BlueskyHandleCheck,
  getBlueskyDnsRecord
} from '@/lib/utils/blueskyAccount'
import { decrypt } from '@/lib/utils/crypto'
import { getServedAuthority } from '@/lib/utils/host'
import { logger } from '@/lib/utils/logger'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { getClaimableHost } from './claimableHost'
import {
  BLUESKY_OAUTH_SCOPE,
  getBlueskyOAuthClient,
  readStoredBlueskySession,
  writeStoredBlueskySession
} from './client'
import { createBlueskyIdentityResolver } from './identityResolver'
import { BLUESKY_NOT_ALLOWED_MESSAGE, isBlueskyAllowed } from './policy'

const INVALID_HANDLE = 'handle.invalid'

// The `scope` claim of a PDS access token, read without verifying it: the
// PDS that issued it was just asked over HTTPS, and the token is only stored.
const getJwtScope = (jwt: string): string => {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')
    )
    const scope = (payload as { scope?: unknown })?.scope
    return typeof scope === 'string' ? scope : ''
  } catch {
    return ''
  }
}

export class BlueskyLinkError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 422 | 429 | 502 = 422
  ) {
    super(message)
  }
}

const HANDLE_PATTERN =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}$/
const isHandle = (value: string) =>
  value.length <= 253 && HANDLE_PATTERN.test(value)

// Each of these reaches other servers on the actor's behalf (and app-password
// tries are guesses against the PDS), so they share one window per actor.
const RATE_LIMIT = { limit: 20, windowMs: 15 * 60 * 1000 }

const limitOutboundAction = async (database: Database, actor: Actor) => {
  const digest = crypto.createHash('sha256').update(actor.id).digest('hex')
  const result = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}bluesky:${digest}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    ...RATE_LIMIT
  })
  if (!result.allowed) {
    throw new BlueskyLinkError(
      `Too many tries. Try again in ${Math.ceil(result.retryAfterSeconds / 60)} minutes.`,
      429
    )
  }
}

// Handles and DIDs only: never a URL, so the resolver cannot be pointed at an
// arbitrary host through this input.
const normalizeIdentifier = (input: string) => {
  const value = input.trim().replace(/^@/, '').toLowerCase()
  if (isAtprotoDid(value)) return value
  if (isHandle(value)) return value
  throw new BlueskyLinkError('Enter a Bluesky handle, like alice.bsky.social.')
}

// A handle needs its own DNS record unless it sits under a domain the PDS
// hands out (".bsky.social" on Bluesky's). When the PDS does not say, show the
// record: extra help is better than none.
const isDomainHandle = async (handle: string, pdsUrl: string) => {
  if (handle === INVALID_HANDLE) return true
  try {
    const response = await safeRemoteFetch({
      url: new URL('/xrpc/com.atproto.server.describeServer', pdsUrl).href,
      maxRedirects: 0,
      maxBodyBytes: 64 * 1024,
      timeoutInMilliseconds: 5000
    })
    if (response.statusCode !== 200) {
      logger.info({
        message: 'Bluesky describeServer failed; showing the DNS record',
        pdsUrl,
        statusCode: response.statusCode
      })
      return true
    }
    const domains: unknown = JSON.parse(response.body).availableUserDomains
    if (!Array.isArray(domains)) return true
    return !domains.some(
      (domain) =>
        typeof domain === 'string' &&
        domain.startsWith('.') &&
        handle.endsWith(domain.toLowerCase())
    )
  } catch (error) {
    logger.info({
      message: 'Bluesky describeServer failed; showing the DNS record',
      pdsUrl,
      err: toLoggableError(error)
    })
    return true
  }
}

const resolveIdentity = async (identifier: string, noCache = false) => {
  try {
    const identity = await createBlueskyIdentityResolver().resolve(identifier, {
      noCache
    })
    // An unverified handle comes back as handle.invalid; keep the one the DID
    // document claims, so the DNS row names the domain to fix.
    const claimed = identity.didDoc.alsoKnownAs
      ?.find((name) => name.startsWith('at://'))
      ?.slice('at://'.length)
      .toLowerCase()
    const verified = identity.handle !== INVALID_HANDLE
    return {
      did: identity.did,
      handle: verified
        ? identity.handle
        : claimed && isHandle(claimed)
          ? claimed
          : INVALID_HANDLE,
      verified,
      pdsUrl: extractPdsUrl(identity.didDoc).href
    }
  } catch (error) {
    logger.info({
      message: 'Bluesky identity did not resolve',
      err: toLoggableError(error)
    })
    throw new BlueskyLinkError(
      'That Bluesky account could not be found. Check the handle and try again.'
    )
  }
}

const isLinkedSession = (raw: string | null): boolean => {
  if (!raw) return false
  try {
    const parsed = JSON.parse(decrypt(raw)) as { type?: unknown }
    return parsed.type === 'oauth' || parsed.type === 'app_password'
  } catch {
    return true
  }
}

export const getBlueskyAccountState = async (
  database: Database,
  actor: Actor
): Promise<BlueskyAccountState> => {
  const account = await database.getBlueskyAccount({ actorId: actor.id })
  // A hosted account has no session, and the server-handle claim is for a
  // linked one: the hosted card manages its handle.
  const hosted = account?.authType === 'hosted'
  const session =
    account && !hosted
      ? await database.getBlueskySession({ did: account.did })
      : null
  const host = getClaimableHost(actor)
  let instanceHandle: BlueskyAccountState['instanceHandle'] = null
  let hostedHolds = false
  if (actor.account?.role === 'admin' && host && !hosted) {
    // A hosted account on this server whose holder may still hold the domain
    // decides it, over any claim (the atproto-did route answers it first).
    // The repo's owner is judged by its hosting profile (owner.ts).
    const hostedRepo = await database.getPdsRepoByHandle({ handle: host })
    hostedHolds =
      hostedRepo !== null &&
      (await database.isEligibleInstanceHandleHolder({
        actorId: hostedRepo.actorId,
        host
      }))
    // A domain that names another profile as its bare-handle holder
    // (Admin › Served domains) leaves this admin ineligible.
    const eligible = await database.isEligibleInstanceHandleHolder({
      actorId: actor.id,
      host
    })
    const holder =
      hostedHolds || !eligible
        ? null
        : await database.getBlueskyAccountByInstanceHandle({ host })
    instanceHandle = {
      host,
      status:
        hostedHolds || !eligible
          ? 'taken'
          : !holder
            ? 'free'
            : // The row this actor's owner holds (owner.ts) is its own.
              holder.actorId === account?.actorId
              ? 'yours'
              : 'taken'
    }
  }
  // A claim this actor can no longer hold (not an admin now, or moved to
  // another domain) answers nothing, nor does one a hosted account
  // overrides; still show it so it can be let go.
  if (
    account?.instanceHandle &&
    (instanceHandle?.host !== account.instanceHandle ||
      instanceHandle.status !== 'yours')
  ) {
    instanceHandle = {
      host: account.instanceHandle,
      status:
        hostedHolds && instanceHandle?.host === account.instanceHandle
          ? 'hosted'
          : 'inactive'
    }
  }
  return {
    oauthAvailable: Boolean(getConfig().bluesky),
    account: account
      ? {
          did: account.did,
          handle: account.handle,
          pdsUrl: account.pdsUrl,
          authType: account.authType,
          domainHandle: account.domainHandle,
          sessionActive: hosted || isLinkedSession(session),
          lastSyncedAt: account.lastSyncedAt
            ? new Date(account.lastSyncedAt).toISOString()
            : null,
          syncError: account.syncError,
          crosspostByDefault: account.crosspostByDefault
        }
      : null,
    instanceHandle
  }
}

// One Bluesky account per profile: a hosted account (lib/services/pds) and a
// linked outside one cannot both exist. A deleted hosted account gives up the
// actor's row, so getPdsRepo finds only live ones.
const HOSTED_ACCOUNT_EXISTS_MESSAGE =
  'Your Bluesky account is hosted on this server. Delete it there before linking another one.'

// The hosted account's own `bluesky_accounts` row (authType `hosted`) counts
// too, so a link never overwrites it. A repo whose PLC identity moved to
// another PDS no longer blocks linking an outside account once its hosted row
// is gone.
const hasHostedBlueskyAccount = async (database: Database, actor: Actor) => {
  const repo = await database.getPdsRepo({ actorId: actor.id })
  if (repo && repo.status !== 'deleted' && getMovedToHost(repo) === null) {
    return true
  }
  return (
    (await database.getBlueskyAccount({ actorId: actor.id }))?.authType ===
    'hosted'
  )
}

const HOSTED_ACCOUNT_MANAGED_MESSAGE =
  'Your Bluesky account is hosted on this server. Manage it under “Host my Bluesky account here”.'

// The actor's link, refusing a hosted account: it is managed by the hosted
// card, not linked or unlinked here.
const requireLinkedAccount = async (
  database: Database,
  actor: Actor,
  message: string
) => {
  const account = await database.getBlueskyAccount({ actorId: actor.id })
  if (!account) throw new BlueskyLinkError(message, 400)
  if (account.authType === 'hosted') {
    throw new BlueskyLinkError(HOSTED_ACCOUNT_MANAGED_MESSAGE, 400)
  }
  return account
}

/**
 * Returns the authorization URL to send the browser to. `requestHost` is the
 * served host the request arrived on.
 */
export const startBlueskyOAuth = async (
  database: Database,
  actor: Actor,
  input: string,
  requestHost?: string
): Promise<string> => {
  if (!(await isBlueskyAllowed(database))) {
    throw new BlueskyLinkError(BLUESKY_NOT_ALLOWED_MESSAGE)
  }
  if (await hasHostedBlueskyAccount(database, actor)) {
    throw new BlueskyLinkError(HOSTED_ACCOUNT_EXISTS_MESSAGE)
  }
  // Sign-in returns to the actor's own domain, where the session cookie must
  // be; one started on another served domain could not finish.
  const domain = getServedAuthority(actor.domain) ?? actor.domain
  if (requestHost !== undefined && requestHost !== domain) {
    throw new BlueskyLinkError(
      `Open Settings on ${domain} to sign in with Bluesky, or use an app password.`,
      400
    )
  }
  const client = getBlueskyOAuthClient(database, domain)
  if (!client) {
    throw new BlueskyLinkError(
      'Bluesky sign-in is not set up on this server. Use an app password.',
      400
    )
  }
  // Refuse a DID another profile holds before the authorization server is
  // involved: finishing the sign-in would make the OAuth client revoke and
  // replace that profile's stored session. (A user who signs in as another
  // account on the authorization server still gets past this; the callback
  // refuses the link, and readers trust a stored session's own `type`.)
  const identifier = normalizeIdentifier(input)
  await limitOutboundAction(database, actor)
  const { did } = await resolveIdentity(identifier)
  const holder = await database.getBlueskyAccountByDid({ did })
  if (
    holder &&
    holder.actorId !==
      (await database.getBlueskyOwnerActorId({ actorId: actor.id }))
  ) {
    throw new BlueskyLinkError(
      'This Bluesky account is already linked to another profile on this server.',
      409
    )
  }
  // Outside the try: a key that will not load is our fault, not the PDS's.
  const oauthClient = await client
  let url: URL
  try {
    url = await oauthClient.authorize(did, {
      scope: BLUESKY_OAUTH_SCOPE,
      // Read back in the callback, which refuses another actor's sign-in.
      state: actor.id
    })
  } catch (error) {
    // The account's servers had no usable sign-in for us (no OAuth metadata,
    // an auth method or scope we can't use, a PAR refusal or outage). Only a
    // failure to find them is routine; the rest needs a look, but the user's
    // way forward is the same: an app password.
    logger[error instanceof OAuthResolverError ? 'info' : 'warn']({
      message: 'Bluesky OAuth could not start',
      actorId: actor.id,
      err: toLoggableError(error)
    })
    throw new BlueskyLinkError(
      'Bluesky sign-in could not start for that account’s server. Try again later, or use an app password.',
      502
    )
  }
  // The browser goes there next; only ever to an HTTPS sign-in page.
  if (url.protocol !== 'https:') {
    throw new BlueskyLinkError(
      'That account’s sign-in page is not secure. Use an app password.',
      502
    )
  }
  return url.href
}

const saveLink = async (
  database: Database,
  actor: Actor,
  identity: { did: string; handle: string; pdsUrl: string },
  authType: 'oauth' | 'app_password'
) => {
  const result = await database.saveBlueskyAccount({
    actorId: actor.id,
    did: identity.did,
    handle: identity.handle,
    pdsUrl: identity.pdsUrl,
    authType,
    domainHandle: await isDomainHandle(identity.handle, identity.pdsUrl)
  })
  if (result === 'did_taken') {
    throw new BlueskyLinkError(
      'This Bluesky account is already linked to another profile on this server.',
      409
    )
  }
}

// The first Home sync starts right after a link instead of at the next
// sweep. A queue failure leaves that to the sweep; the link itself stands.
const queueHomeSync = async (actor: Actor) => {
  try {
    await getQueue().publish({
      id: `bluesky-home:${actor.id}:linked:${Date.now()}`,
      name: SYNC_BLUESKY_HOME_JOB_NAME,
      data: { actorId: actor.id }
    })
  } catch (error) {
    logger.warn({
      message: 'Bluesky Home sync could not be queued after linking',
      actorId: actor.id,
      err: toLoggableError(error)
    })
  }
}

export type BlueskyCallbackResult = 'linked' | 'did_taken' | 'failed'

export const completeBlueskyOAuth = async (
  database: Database,
  actor: Actor,
  params: URLSearchParams
): Promise<BlueskyCallbackResult> => {
  if (!(await isBlueskyAllowed(database))) return 'failed'
  if (await hasHostedBlueskyAccount(database, actor)) return 'failed'
  // The same canonical domain startBlueskyOAuth used: the session is tied to
  // that client_id.
  const client = getBlueskyOAuthClient(
    database,
    getServedAuthority(actor.domain) ?? actor.domain
  )
  if (!client) return 'failed'
  // The callback stores a session for the DID before we decide; on any
  // outcome but a link, drop it unless a link uses the DID.
  const dropUnlinkedSession = async (did: string) => {
    if (!(await database.getBlueskyAccountByDid({ did }))) {
      await database.deleteBlueskySession({ did })
    }
  }
  let result: { session: { did: string }; state?: string | null }
  try {
    result = await (await client).callback(params)
  } catch (error) {
    // `error=` in the redirect is the user (or their server) declining;
    // anything else is a failure on our side or theirs that needs a look.
    logger[params.has('error') ? 'info' : 'warn']({
      message: 'Bluesky OAuth callback failed',
      actorId: actor.id,
      err: toLoggableError(error)
    })
    return 'failed'
  }
  const did = result.session.did
  // The state was minted for one actor. Finishing it as another one (a forged
  // or shared callback link) would link a stranger's Bluesky account.
  if (result.state !== actor.id) {
    logger.warn({
      message: 'Bluesky OAuth callback for another actor refused',
      actorId: actor.id
    })
    await dropUnlinkedSession(did)
    return 'failed'
  }

  try {
    await saveLink(database, actor, await resolveIdentity(did, true), 'oauth')
  } catch (error) {
    const taken = error instanceof BlueskyLinkError && error.status === 409
    if (!taken) {
      logger.error({
        message: 'Bluesky OAuth link could not be saved',
        actorId: actor.id,
        err: toLoggableError(error)
      })
    }
    await dropUnlinkedSession(did)
    return taken ? 'did_taken' : 'failed'
  }
  await queueHomeSync(actor)
  return 'linked'
}

export const linkBlueskyAppPassword = async (
  database: Database,
  actor: Actor,
  input: { identifier: string; password: string }
) => {
  if (!(await isBlueskyAllowed(database))) {
    throw new BlueskyLinkError(BLUESKY_NOT_ALLOWED_MESSAGE)
  }
  if (await hasHostedBlueskyAccount(database, actor)) {
    throw new BlueskyLinkError(HOSTED_ACCOUNT_EXISTS_MESSAGE)
  }
  // Only the app-password shape: a main password must never be stored.
  if (!BLUESKY_APP_PASSWORD_PATTERN.test(input.password.trim())) {
    throw new BlueskyLinkError(
      'Use an app password, like abcd-efgh-ijkl-mnop, not your main password.'
    )
  }
  const identifier = normalizeIdentifier(input.identifier)
  await limitOutboundAction(database, actor)
  const identity = await resolveIdentity(identifier)
  let body: {
    did?: unknown
    accessJwt?: unknown
    refreshJwt?: unknown
  }
  let statusCode: number
  try {
    const response = await safeRemoteFetch({
      url: new URL('/xrpc/com.atproto.server.createSession', identity.pdsUrl)
        .href,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: identity.did,
        password: input.password.trim()
      }),
      maxRedirects: 0,
      maxBodyBytes: 64 * 1024
    })
    statusCode = response.statusCode
    body = statusCode === 200 ? JSON.parse(response.body) : {}
  } catch (error) {
    logger.info({
      message: 'Bluesky app password sign-in failed',
      actorId: actor.id,
      err: toLoggableError(error)
    })
    throw new BlueskyLinkError(
      'The Bluesky server could not be reached. Try again later.',
      502
    )
  }
  if (statusCode === 401 || statusCode === 400) {
    throw new BlueskyLinkError('The handle or app password is wrong.')
  }
  if (
    statusCode !== 200 ||
    body.did !== identity.did ||
    typeof body.accessJwt !== 'string' ||
    typeof body.refreshJwt !== 'string'
  ) {
    throw new BlueskyLinkError(
      'The Bluesky server gave an unexpected answer. Try again later.',
      502
    )
  }
  // A main password in the app-password shape would sign in with full
  // access; only an app-password session (scope com.atproto.appPass…) is kept.
  if (!getJwtScope(body.accessJwt).startsWith('com.atproto.appPass')) {
    throw new BlueskyLinkError(
      'Use an app password, like abcd-efgh-ijkl-mnop, not your main password.'
    )
  }
  await saveLink(database, actor, identity, 'app_password')
  await writeStoredBlueskySession(database, identity.did, {
    type: 'app_password',
    accessJwt: body.accessJwt,
    refreshJwt: body.refreshJwt
  })
  await queueHomeSync(actor)
}

// Best-effort: a slow or failing revoke must never block or fail the unlink.
const REVOKE_TIMEOUT_MS = 5_000

const logRevokeFailure = (
  did: string,
  error: unknown,
  tokenType?: 'refresh_token' | 'access_token'
) =>
  logger.warn({
    message: 'Bluesky unlink could not end the session at Bluesky',
    did,
    ...(tokenType ? { tokenType } : {}),
    err: toLoggableError(error)
  })

const withDeadline = async <T>(
  work: (signal: AbortSignal) => Promise<T>,
  onLateError: (error: unknown) => void
): Promise<T> => {
  const controller = new AbortController()
  const workPromise = work(controller.signal)
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  try {
    return await Promise.race([
      workPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          reject(new Error('Bluesky revoke timed out'))
        }, REVOKE_TIMEOUT_MS)
      })
    ])
  } finally {
    clearTimeout(timer)
    controller.abort()
    // A revoke that outlives the deadline must not become an unhandled
    // rejection, and its failure is still worth a log line.
    if (timedOut) workPromise.catch(onLateError)
  }
}

// Ends this server's session at Bluesky without touching the stored session:
// the OAuth grant is revoked through a server agent built from `serverFactory`
// (never `restore`/`revoke`, which can delete the stored session), and an
// app-password link deletes the session its refresh token names. A missing
// session, or one being moved out, is nothing to revoke.
const revokeBlueskyAccess = async (
  database: Database,
  actor: Actor,
  account: { did: string; pdsUrl: string },
  signal: AbortSignal
) => {
  const stored = await readStoredBlueskySession(database, account.did)
  if (!stored || stored.type === 'move-out') return
  if (stored.type === 'app_password') {
    const response = await safeRemoteFetch({
      url: new URL('/xrpc/com.atproto.server.deleteSession', account.pdsUrl)
        .href,
      method: 'POST',
      headers: { Authorization: `Bearer ${stored.refreshJwt}` },
      maxRedirects: 0,
      maxBodyBytes: 64 * 1024,
      signal
    })
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(`Bluesky deleteSession answered ${response.statusCode}`)
    }
    return
  }
  const clientPromise = getBlueskyOAuthClient(
    database,
    getServedAuthority(actor.domain) ?? actor.domain
  )
  if (!clientPromise) return
  const client = await clientPromise
  if (signal.aborted) return
  // Re-read under the client's refresh lock so a concurrent token refresh
  // finishes first and we revoke the tokens it wrote.
  const fresh = await client.runtime.usingLock(
    `@atproto-oauth-client-${account.did}`,
    () => readStoredBlueskySession(database, account.did)
  )
  if (signal.aborted || !fresh || fresh.type !== 'oauth') return
  const { tokenSet, authMethod, dpopJwk } = fresh.session
  const dpopKey = await JoseKey.fromJWK(dpopJwk)
  if (signal.aborted) return
  const server = await client.serverFactory.fromIssuer(
    tokenSet.iss,
    authMethod,
    dpopKey,
    { allowStale: true, signal }
  )
  const tokens: Array<['refresh_token' | 'access_token', string]> = []
  if (tokenSet.refresh_token) {
    tokens.push(['refresh_token', tokenSet.refresh_token])
  }
  if (tokenSet.access_token) {
    tokens.push(['access_token', tokenSet.access_token])
  }
  for (const [tokenType, token] of tokens) {
    if (signal.aborted) return
    try {
      await server.request('revocation', {
        token,
        token_type_hint: tokenType
      })
    } catch (error) {
      logRevokeFailure(account.did, error, tokenType)
    }
  }
}

// Removes the link and the stored session, ending this server's session at
// Bluesky first (best-effort: a slow or failing revoke never blocks the
// unlink). The Bluesky account itself, its posts and followers stay.
// A hosted account is refused: its row goes with the account itself.
export const unlinkBluesky = async (database: Database, actor: Actor) => {
  const account = await database.getBlueskyAccount({ actorId: actor.id })
  if (account?.authType === 'hosted') {
    throw new BlueskyLinkError(HOSTED_ACCOUNT_MANAGED_MESSAGE, 400)
  }
  if (!account) return
  try {
    await withDeadline(
      (signal) => revokeBlueskyAccess(database, actor, account, signal),
      (error) => logRevokeFailure(account.did, error)
    )
  } catch (error) {
    logRevokeFailure(account.did, error)
  }
  // Only the row read above: a re-link to another DID that landed during the
  // wait is a fresh link and stays.
  await database.deleteBlueskyAccount({ actorId: actor.id, did: account.did })
}

const DNS_NOT_FOUND = new Set(['ENOTFOUND', 'ENODATA'])

// null when DNS could not answer (a timeout, a failing server): that is not
// the same as a missing record.
const hasDnsRecord = async (
  handle: string,
  did: string
): Promise<boolean | null> => {
  const { name, value } = getBlueskyDnsRecord(handle, did)
  try {
    return (await resolveTxt(name)).some((chunks) => chunks.join('') === value)
  } catch (error) {
    if (DNS_NOT_FOUND.has((error as NodeJS.ErrnoException).code ?? '')) {
      return false
    }
    logger.warn({
      message: 'Bluesky handle DNS lookup failed',
      name,
      err: toLoggableError(error)
    })
    return null
  }
}

export const checkBlueskyHandle = async (
  database: Database,
  actor: Actor
): Promise<BlueskyHandleCheck> => {
  const account = await requireLinkedAccount(
    database,
    actor,
    'No Bluesky account is linked.'
  )
  if (!(await isBlueskyAllowed(database))) {
    throw new BlueskyLinkError(BLUESKY_NOT_ALLOWED_MESSAGE)
  }
  await limitOutboundAction(database, actor)
  const identity = await resolveIdentity(account.did, true)
  const { handle, verified } = identity
  await database.updateBlueskyAccountIdentity({
    actorId: actor.id,
    handle,
    pdsUrl: identity.pdsUrl,
    domainHandle: await isDomainHandle(handle, identity.pdsUrl)
  })
  return {
    handle,
    verified,
    dnsRecord: await hasDnsRecord(handle, account.did)
  }
}

// Whether new public posts go to Bluesky when the post does not say.
export const updateBlueskyCrosspostDefault = async (
  database: Database,
  actor: Actor,
  crosspostByDefault: boolean
) => {
  if (!(await database.getBlueskyAccount({ actorId: actor.id }))) {
    throw new BlueskyLinkError('Link a Bluesky account first.')
  }
  await database.updateBlueskyCrosspostDefault({
    actorId: actor.id,
    crosspostByDefault
  })
}

export const setBlueskyInstanceHandle = async (
  database: Database,
  actor: Actor,
  enabled: boolean
) => {
  // Anyone may let go of a claim (an admin who lost the role included); only
  // an admin may take one.
  if (!enabled) {
    await database.setBlueskyInstanceHandle({ actorId: actor.id, host: null })
    return
  }
  if (actor.account?.role !== 'admin') {
    throw new BlueskyLinkError('Only an admin can use this server’s name.', 400)
  }
  const host = getClaimableHost(actor)
  if (!host) {
    throw new BlueskyLinkError('This server’s address cannot be a handle.', 400)
  }
  await requireLinkedAccount(database, actor, 'Link a Bluesky account first.')
  if (
    !(await database.isEligibleInstanceHandleHolder({
      actorId: actor.id,
      host
    }))
  ) {
    throw new BlueskyLinkError(
      `Another profile already answers for ${host}.`,
      409
    )
  }
  const saved = await database.setBlueskyInstanceHandle({
    actorId: actor.id,
    host
  })
  if (!saved) {
    throw new BlueskyLinkError(
      `Another profile already answers for ${host}.`,
      409
    )
  }
}
