import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import { getServedAuthority } from '@/lib/utils/host'
import { logger } from '@/lib/utils/logger'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  type StoredBlueskySession,
  blueskyOAuthClientKind,
  getBlueskyOAuthClient,
  readStoredBlueskySession
} from './client'
import { withBlueskyFetchSignal } from './fetch'

// Best-effort: a slow or failing revoke must never block or fail the action.
const REVOKE_TIMEOUT_MS = 5_000

const logRevokeFailure = (
  did: string,
  error: unknown,
  tokenType?: 'refresh_token' | 'access_token'
) =>
  logger.warn({
    message: 'Bluesky could not end the session at Bluesky',
    did,
    ...(tokenType ? { tokenType } : {}),
    err: toLoggableError(error)
  })

const withDeadline = async <T>(
  work: (signal: AbortSignal) => Promise<T>,
  onLateError: (error: unknown) => void
): Promise<T> => {
  const controller = new AbortController()
  // The atproto client's `server.request` takes no signal; the store carries
  // the deadline into blueskyFetch, which every request goes through.
  const workPromise = withBlueskyFetchSignal(controller.signal, () =>
    work(controller.signal)
  )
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
// app-password link deletes the session its refresh token names. A session
// being moved out is nothing to revoke.
const revokeStoredSession = async (
  database: Database,
  actor: Actor,
  account: { did: string; pdsUrl: string },
  stored: StoredBlueskySession,
  signal: AbortSignal
) => {
  if (stored.type === 'move-out') return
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
  // The old full-access client is gone, so nothing here can revoke its grant.
  if (blueskyOAuthClientKind(stored) !== 'scoped') return
  const clientPromise = getBlueskyOAuthClient(
    database,
    getServedAuthority(actor.domain) ?? actor.domain
  )
  if (!clientPromise) return
  const client = await clientPromise
  if (signal.aborted) return
  const { tokenSet, authMethod, dpopJwk } = stored.session
  // Loaded here: `@atproto/*` is ESM-only and this module is reached from
  // CommonJS scripts through the job registry.
  const { JoseKey } = await import('@atproto/oauth-client-node')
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

// The stored session as it is now, re-read under the client's refresh lock so
// a concurrent token refresh finishes first and we revoke the tokens it wrote.
const revokeCurrentSession = async (
  database: Database,
  actor: Actor,
  account: { did: string; pdsUrl: string },
  signal: AbortSignal
) => {
  const stored = await readStoredBlueskySession(database, account.did)
  if (!stored || stored.type === 'move-out') return
  if (stored.type === 'app_password') {
    await revokeStoredSession(database, actor, account, stored, signal)
    return
  }
  // The old full-access client is gone, so nothing here can revoke its grant.
  if (blueskyOAuthClientKind(stored) !== 'scoped') return
  const clientPromise = getBlueskyOAuthClient(
    database,
    getServedAuthority(actor.domain) ?? actor.domain
  )
  if (!clientPromise) return
  const client = await clientPromise
  if (signal.aborted) return
  const fresh = await client.runtime.usingLock(
    `@atproto-oauth-client-${account.did}`,
    () => readStoredBlueskySession(database, account.did)
  )
  if (signal.aborted || !fresh || fresh.type !== 'oauth') return
  await revokeStoredSession(database, actor, account, fresh, signal)
}

// Best effort: never throws, and stops at the deadline.
const bestEffort = async (
  did: string,
  work: (signal: AbortSignal) => Promise<void>
) => {
  try {
    await withDeadline(work, (error) => logRevokeFailure(did, error))
  } catch (error) {
    logRevokeFailure(did, error)
  }
}

/**
 * Ends the account's current session at Bluesky, best effort. Used where the
 * stored session is still the one to revoke (unlink, profile deletion).
 */
export const revokeBlueskyAccess = (
  database: Database,
  actor: Actor,
  account: { did: string; pdsUrl: string }
) =>
  bestEffort(account.did, (signal) =>
    revokeCurrentSession(database, actor, account, signal)
  )

/**
 * Revokes a stored session's grant at Bluesky, best effort. `stored` is the
 * value read before the link was replaced, since saving a link deletes the old
 * session row.
 */
export const revokeBlueskyGrant = async (
  database: Database,
  actor: Actor,
  account: { did: string; pdsUrl: string },
  stored: StoredBlueskySession
) => {
  if (stored.type === 'move-out') return
  await bestEffort(account.did, (signal) =>
    revokeStoredSession(database, actor, account, stored, signal)
  )
}
