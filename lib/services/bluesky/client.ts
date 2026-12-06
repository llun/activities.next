import type {
  NodeOAuthClient,
  NodeSavedSession,
  NodeSavedSessionStore,
  NodeSavedStateStore,
  RuntimeLock
} from '@atproto/oauth-client-node'
import crypto from 'node:crypto'

import { type Config, buildBaseURL, getConfig } from '@/lib/config'
import type { Database } from '@/lib/database/types'
import { decrypt, encrypt } from '@/lib/utils/crypto'

import { blueskyFetch } from './fetch'

// The AppView every app.bsky read goes through: the user's PDS forwards the
// call to Bluesky's AppView, which is why each rpc scope names it as audience.
export const BLUESKY_APPVIEW_SERVICE = 'did:web:api.bsky.app#bsky_appview'

// The collections this server writes (create) and removes (delete).
const BLUESKY_REPO_COLLECTIONS = [
  'app.bsky.feed.post',
  'app.bsky.feed.like',
  'app.bsky.feed.repost',
  'app.bsky.graph.follow'
]
// The image types a post or profile uploads.
const BLUESKY_BLOB_TYPES = ['image/jpeg', 'image/png', 'image/webp']
// The app.bsky reads this server makes, all through Bluesky's AppView.
const BLUESKY_APPVIEW_RPC = [
  'app.bsky.actor.getPreferences',
  'app.bsky.actor.getProfile',
  'app.bsky.feed.getPosts',
  'app.bsky.feed.getTimeline',
  'app.bsky.notification.listNotifications',
  'app.bsky.notification.updateSeen'
]

// `#` separates a permission from its parameters, so the service DID's own
// `#` is percent-encoded inside the scope string.
const BLUESKY_APPVIEW_AUD = BLUESKY_APPVIEW_SERVICE.replaceAll('#', '%23')

// Exactly what this server uses: the atproto base, create/delete on the
// collections it writes, the image types it uploads, and the AppView reads.
// An app.bsky call goes through the user's PDS to Bluesky's AppView, so each
// rpc scope names that AppView as its audience.
export const BLUESKY_OAUTH_SCOPE = [
  'atproto',
  ...BLUESKY_REPO_COLLECTIONS.map(
    (collection) => `repo:${collection}?action=create&action=delete`
  ),
  ...BLUESKY_BLOB_TYPES.map((type) => `blob:${type}`),
  ...BLUESKY_APPVIEW_RPC.map((nsid) => `rpc:${nsid}?aud=${BLUESKY_APPVIEW_AUD}`)
].join(' ')

// What sign-in asked for before the narrow scopes: full repo write and any
// RPC. A PDS that does not know the granular scopes still accepts this.
export const BLUESKY_LEGACY_OAUTH_SCOPE = 'atproto transition:generic'

// The client metadata lists both sets: a grant made before the narrow scopes
// refreshes against this same metadata, and an older PDS falls back to the
// legacy scope at sign-in.
export const BLUESKY_CLIENT_SCOPE = [
  ...new Set([
    ...BLUESKY_OAUTH_SCOPE.split(' '),
    ...BLUESKY_LEGACY_OAUTH_SCOPE.split(' ')
  ])
].join(' ')

/**
 * What a grant covers: the narrow set this server asks for, full access
 * (`transition:generic`), or neither (refuse it).
 */
export const describeBlueskyGrant = (
  scope: string | undefined
): 'narrow' | 'full' | 'insufficient' => {
  const granted = new Set((scope ?? '').split(/\s+/).filter(Boolean))
  if (!granted.has('atproto')) return 'insufficient'
  if (granted.has('transition:generic')) return 'full'
  return BLUESKY_OAUTH_SCOPE.split(' ').every((token) => granted.has(token))
    ? 'narrow'
    : 'insufficient'
}

const STATE_TTL_MS = 60 * 60 * 1000
// Longer than the slowest refresh chain (identity, token call, nonce retry),
// so a second instance never sees a live refresh's lock as abandoned.
const LOCK_TTL_MS = 3 * 60 * 1000
const LOCK_WAIT_MS = 30 * 1000
const LOCK_POLL_MS = 200

// Each served domain is its own OAuth client (client_id is a URL on it), so a
// sign-in starts and returns on the domain the actor lives on, where its
// session cookie is. A session is tied to that client_id, so later calls for
// an account use the client of its actor's domain too.
export const getBlueskyOAuthUrls = (domain: string) => {
  const base = buildBaseURL(domain)
  return {
    clientId: `${base}/api/v1/bluesky/client-metadata.json`,
    jwksUri: `${base}/api/v1/bluesky/jwks.json`,
    redirectUri: `${base}/api/v1/bluesky/callback`
  }
}

// What `bluesky_sessions` holds for a DID, encrypted with the server secret.
// The tag keeps an app-password session, an OAuth session and an in-progress
// move-out session from ever being read as one another.
export type StoredBlueskyMoveOutSession = {
  type: 'move-out'
  pdsUrl: string
  destDid: string
  handle: string
  accessJwt: string
  refreshJwt: string
  importedRev: string | null
  switchedAt: number | null
}

export type StoredBlueskySession =
  | { type: 'oauth'; session: NodeSavedSession }
  | { type: 'app_password'; accessJwt: string; refreshJwt: string }
  | StoredBlueskyMoveOutSession

export const readStoredBlueskySession = async (
  database: Database,
  did: string
): Promise<StoredBlueskySession | null> => {
  const value = await database.getBlueskySession({ did })
  return value ? (JSON.parse(decrypt(value)) as StoredBlueskySession) : null
}

// Deletes the DID's session only while it is still of `type`: a relink of the
// other kind that landed meanwhile is a fresh session and stays.
// shortcut: read-then-delete, not one statement; a relink between the two is
// still lost, move the check into the DELETE if that shows up.
export const deleteStoredBlueskySession = async (
  database: Database,
  did: string,
  type: StoredBlueskySession['type']
) => {
  const stored = await readStoredBlueskySession(database, did)
  if (stored?.type === type) await database.deleteBlueskySession({ did })
}

export const writeStoredBlueskySession = (
  database: Database,
  did: string,
  session: StoredBlueskySession
) =>
  database.setBlueskySession({
    did,
    session: encrypt(JSON.stringify(session))
  })

const createStateStore = (database: Database): NodeSavedStateStore => ({
  get: async (key) => {
    const value = await database.getBlueskyOAuthState({ key })
    return value ? JSON.parse(decrypt(value)) : undefined
  },
  set: (key, state) =>
    database.setBlueskyOAuthState({
      key,
      state: encrypt(JSON.stringify(state)),
      expiresAt: Date.now() + STATE_TTL_MS
    }),
  del: (key) => database.deleteBlueskyOAuthState({ key })
})

const createSessionStore = (database: Database): NodeSavedSessionStore => ({
  get: async (did) => {
    const stored = await readStoredBlueskySession(database, did)
    return stored?.type === 'oauth' ? stored.session : undefined
  },
  set: (did, session) =>
    writeStoredBlueskySession(database, did, { type: 'oauth', session }),
  del: (did) => deleteStoredBlueskySession(database, did, 'oauth')
})

// Another holder kept the lock past the wait; `lockName` says which lock.
export class BlueskyLockTimeoutError extends Error {
  constructor(readonly lockName: string) {
    super('Timed out waiting for a Bluesky lock')
    this.name = 'BlueskyLockTimeoutError'
  }
}

// Refresh tokens are single use, so two processes refreshing one session at
// once would revoke it. The lock is a row in the shared lock table, so it
// holds across every instance of the server.
export const createBlueskyLock =
  (database: Database): RuntimeLock =>
  async (name, fn) => {
    const lockKey = `bluesky:${crypto.createHash('sha256').update(name).digest('hex')}`
    const deadline = Date.now() + LOCK_WAIT_MS
    for (;;) {
      const lock = await database.acquireImportLock({
        lockKey,
        ttlMs: LOCK_TTL_MS
      })
      if (lock) {
        try {
          return await fn()
        } finally {
          await database.releaseImportLock({ lockKey, token: lock.token })
        }
      }
      if (Date.now() > deadline) {
        throw new BlueskyLockTimeoutError(name)
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS))
    }
  }

const buildClient = async (
  database: Database,
  config: Config & { bluesky: NonNullable<Config['bluesky']> },
  domain: string
) => {
  // Loaded on first use: `@atproto/*` is ESM-only (multiformats), and the job
  // registry and actor deletion reach this module from CommonJS scripts. Only
  // bare package specifiers: under tsx/cjs `import()` stays native, so a
  // relative or `@/` path would not resolve there.
  const [
    { AtprotoHandleResolverNode, JoseKey, NodeOAuthClient },
    { createIdentityResolver }
  ] = await Promise.all([
    import('@atproto/oauth-client-node'),
    import('@atproto-labs/identity-resolver')
  ])
  const keyset = await Promise.all(
    config.bluesky.oauthPrivateKeys.map((jwk) => JoseKey.fromJWK(jwk))
  )
  const { clientId, jwksUri, redirectUri } = getBlueskyOAuthUrls(domain)
  return new NodeOAuthClient({
    clientMetadata: {
      client_id: clientId,
      client_name: config.serviceName || config.host,
      client_uri: buildBaseURL(domain),
      redirect_uris: [redirectUri as `https://${string}`],
      scope: BLUESKY_CLIENT_SCOPE,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      application_type: 'web',
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: 'ES256',
      dpop_bound_access_tokens: true,
      jwks_uri: jwksUri as `https://${string}`
    },
    keyset,
    fetch: blueskyFetch,
    // The same resolver as `createBlueskyIdentityResolver` (identityResolver.ts).
    identityResolver: createIdentityResolver({
      fetch: blueskyFetch,
      handleResolver: new AtprotoHandleResolverNode({ fetch: blueskyFetch })
    }),
    stateStore: createStateStore(database),
    sessionStore: createSessionStore(database),
    requestLock: createBlueskyLock(database)
  })
}

const MAX_CACHED_CLIENTS = 64

let cached:
  | {
      database: Database
      config: Config
      clients: Map<string, Promise<NodeOAuthClient>>
    }
  | undefined

/**
 * The OAuth client of one served domain; null when no OAuth keys are
 * configured (app passwords still work).
 */
export const getBlueskyOAuthClient = (
  database: Database,
  domain: string
): Promise<NodeOAuthClient> | null => {
  const config = getConfig()
  const bluesky = config.bluesky
  if (!bluesky) return null
  if (cached?.database !== database || cached.config !== config) {
    cached = { database, config, clients: new Map() }
  }
  const clients = cached.clients
  const key = domain.toLowerCase()
  let client = clients.get(key)
  if (!client) {
    // A wildcard trusted host can name any number of subdomains; keep the
    // cache bounded. shortcut: drops every client at the cap, swap for an LRU
    // if a server ever serves more domains than this.
    if (clients.size >= MAX_CACHED_CLIENTS) clients.clear()
    client = buildClient(database, { ...config, bluesky }, key)
    // A bad key must not stay cached as a rejected promise.
    const built = client
    built.catch(() => {
      if (clients.get(key) === built) clients.delete(key)
    })
    clients.set(key, built)
  }
  return client
}
