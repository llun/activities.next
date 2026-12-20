import type {
  NodeOAuthClient,
  NodeSavedSession,
  NodeSavedSessionStore,
  NodeSavedStateStore,
  RuntimeLock
} from '@atproto/oauth-client-node'
import crypto from 'node:crypto'

import { type Config, buildBaseURL, getConfig } from '@/lib/config'
import { DEFAULT_BLUESKY_MODERATION_DID } from '@/lib/config/blueskyPds'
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
// The app.bsky methods this server calls (reads, plus marking notifications
// seen), all through Bluesky's AppView.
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

// What a link needs: the atproto base, create/delete on the collections this
// server writes, the image types it uploads, and the AppView reads. An
// app.bsky call goes through the user's PDS to Bluesky's AppView, so each rpc
// scope names that AppView as its audience.
const BLUESKY_REQUIRED_SCOPE = [
  'atproto',
  ...BLUESKY_REPO_COLLECTIONS.map(
    (collection) => `repo:${collection}?action=create&action=delete`
  ),
  ...BLUESKY_BLOB_TYPES.map((type) => `blob:${type}`),
  ...BLUESKY_APPVIEW_RPC.map((nsid) => `rpc:${nsid}?aud=${BLUESKY_APPVIEW_AUD}`)
]

// Rewriting a post (an edit sent to its copy, putRecord). Asked for apart from
// the rest, so a link made before it was asked for still reads as narrow.
export const BLUESKY_POST_UPDATE_SCOPE = 'repo:app.bsky.feed.post?action=update'

// Bluesky's moderation service, which a report goes to through the user's PDS.
export const BLUESKY_MODERATION_SERVICE = DEFAULT_BLUESKY_MODERATION_DID

// Who may quote a copy (an app.bsky.feed.postgate beside it), blocks, mutes
// and reports. Asked for apart from the required set, as the update scope is:
// a link made before them stays narrow and works, without these.
export const BLUESKY_QUOTE_SETTINGS_SCOPE =
  'repo:app.bsky.feed.postgate?action=create&action=update&action=delete'
export const BLUESKY_BLOCK_SCOPE =
  'repo:app.bsky.graph.block?action=create&action=delete'
export const BLUESKY_MUTE_SCOPES = [
  'app.bsky.graph.muteActor',
  'app.bsky.graph.unmuteActor'
].map((nsid) => `rpc:${nsid}?aud=${BLUESKY_APPVIEW_AUD}`)
export const BLUESKY_REPORT_SCOPE = `rpc:com.atproto.moderation.createReport?aud=${BLUESKY_MODERATION_SERVICE.replaceAll('#', '%23')}`

// The optional scopes, by what each lets this server do on Bluesky.
export const BLUESKY_OPTIONAL_SCOPES = {
  edits: [BLUESKY_POST_UPDATE_SCOPE],
  quoteSettings: [BLUESKY_QUOTE_SETTINGS_SCOPE],
  blocks: [BLUESKY_BLOCK_SCOPE],
  mutes: BLUESKY_MUTE_SCOPES,
  reports: [BLUESKY_REPORT_SCOPE]
} as const
export type BlueskyOptionalFeature = keyof typeof BLUESKY_OPTIONAL_SCOPES
// The features that came with blocks and quote settings, which a link made
// before them is asked to sign in again for.
export const BLUESKY_MODERATION_FEATURES: BlueskyOptionalFeature[] = [
  'quoteSettings',
  'blocks',
  'mutes',
  'reports'
]

// The required set alone: asked for when a server refuses an optional scope
// (say, it still holds the scoped client document from before that one was
// listed), so the link stays narrow and only goes without those features.
export const BLUESKY_OAUTH_SCOPE_WITHOUT_UPDATE =
  BLUESKY_REQUIRED_SCOPE.join(' ')

// The required set and edits, without the moderation scopes: the step between
// the two, so a server that only lacks the newer scopes keeps edits.
export const BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION = [
  ...BLUESKY_REQUIRED_SCOPE,
  BLUESKY_POST_UPDATE_SCOPE
].join(' ')

// Exactly what this server uses.
export const BLUESKY_OAUTH_SCOPE = [
  ...BLUESKY_REQUIRED_SCOPE,
  ...Object.values(BLUESKY_OPTIONAL_SCOPES).flat()
].join(' ')

// Which client a stored OAuth session (or a pending sign-in) belongs to.
// `scoped` is this server's only client, whose document lists the narrow set.
// `legacy` (no tag) is the old full-access client (`atproto
// transition:generic`), which is gone: its client document is no longer
// served, so such a session cannot refresh and counts as ended.
export type BlueskyOAuthClientKind = 'legacy' | 'scoped'

/**
 * What a grant covers: the narrow set this server asks for, or not enough of
 * it (refuse it).
 */
export const describeBlueskyGrant = (
  scope: string | undefined
): 'narrow' | 'insufficient' => {
  const granted = new Set((scope ?? '').split(/\s+/).filter(Boolean))
  if (!granted.has('atproto')) return 'insufficient'
  return BLUESKY_REQUIRED_SCOPE.every((token) => granted.has(token))
    ? 'narrow'
    : 'insufficient'
}

/**
 * Whether a grant allows an optional feature: a narrow grant that holds every
 * scope the feature needs.
 */
export const blueskyGrantAllows = (
  scope: string | undefined,
  feature: BlueskyOptionalFeature
) => {
  if (describeBlueskyGrant(scope) !== 'narrow') return false
  const granted = new Set((scope ?? '').split(/\s+/))
  return BLUESKY_OPTIONAL_SCOPES[feature].every((token) => granted.has(token))
}

/** Whether a grant may rewrite a post: it holds the update scope. */
export const blueskyGrantCanEditPosts = (scope: string | undefined) =>
  blueskyGrantAllows(scope, 'edits')

/**
 * Whether a stored session allows an optional feature: an app password writes
 * anything, an OAuth session of this server's client what its grant covers,
 * one of the old full-access client or a move-out nothing.
 */
export const storedSessionAllows = (
  session: StoredBlueskySession,
  feature: BlueskyOptionalFeature
) =>
  session.type === 'app_password' ||
  (session.type === 'oauth' &&
    blueskyOAuthClientKind(session) === 'scoped' &&
    blueskyGrantAllows(session.session.tokenSet?.scope, feature))

// Whether a stored session may rewrite a post: an app password writes
// anything, an OAuth session what its grant covers.
const storedSessionCanEditPosts = (session: StoredBlueskySession) =>
  storedSessionAllows(session, 'edits')

const STATE_TTL_MS = 60 * 60 * 1000
// Longer than the slowest refresh chain (identity, token call, nonce retry),
// so a second instance never sees a live refresh's lock as abandoned.
const LOCK_TTL_MS = 3 * 60 * 1000
const LOCK_WAIT_MS = 30 * 1000
const LOCK_POLL_MS = 200

// Each served domain is its own OAuth client (client_id is a URL on it), so a
// sign-in starts and returns on the domain the actor lives on, where its
// session cookie is. A session is tied to that client_id, so later calls for
// an account use the client of its actor's domain too. The client_id keeps the
// `-scoped` name it had beside the old full-access client: links are bound to
// it.
export const getBlueskyOAuthUrls = (domain: string) => {
  const base = buildBaseURL(domain)
  return {
    clientId: `${base}/api/v1/bluesky/client-metadata-scoped.json`,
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
  | {
      type: 'oauth'
      session: NodeSavedSession
      client?: 'scoped'
      // When a sign-in last asked for the postgate, block, mute and report
      // scopes and got a grant without some of them (its server refused an
      // optional scope), kept on every refresh: the link is not asked to sign
      // in again for them until BLUESKY_MODERATION_ASK_INTERVAL_MS has passed.
      moderationAskedAt?: string
    }
  | { type: 'app_password'; accessJwt: string; refreshJwt: string }
  | StoredBlueskyMoveOutSession

// Which client a stored session belongs to. Absent means legacy, so every row
// written before the scoped client reads as legacy.
export const blueskyOAuthClientKind = (
  stored: StoredBlueskySession
): BlueskyOAuthClientKind =>
  stored.type === 'oauth' && stored.client === 'scoped' ? 'scoped' : 'legacy'

export const readStoredBlueskySession = async (
  database: Database,
  did: string
): Promise<StoredBlueskySession | null> => {
  const value = await database.getBlueskySession({ did })
  if (!value) return null
  const stored = JSON.parse(decrypt(value)) as StoredBlueskySession
  // A session stored before `canEditPosts` existed reads as unable to edit
  // until rewritten; its first use records what its grant allows. One of the
  // old full-access client was stored as able to edit and no longer is.
  const canEditPosts = storedSessionCanEditPosts(stored)
  if (
    canEditPosts ||
    (stored.type === 'oauth' && blueskyOAuthClientKind(stored) === 'legacy')
  ) {
    await database.markBlueskySessionCanEditPosts({
      did,
      session: value,
      canEditPosts
    })
  }
  return stored
}

// Deletes the DID's session only while it is still of `type`: a relink of the
// other kind that landed meanwhile is a fresh session and stays.
// shortcut: read-then-delete, not one statement; a relink between the two is
// still lost, move the check into the DELETE if that shows up.
export const deleteStoredBlueskySession = async (
  database: Database,
  did: string,
  type: StoredBlueskySession['type'],
  // For an OAuth row, also only while it belongs to this client.
  oauthKind?: BlueskyOAuthClientKind
) => {
  const stored = await readStoredBlueskySession(database, did)
  if (stored?.type !== type) return
  if (oauthKind && blueskyOAuthClientKind(stored) !== oauthKind) return
  await database.deleteBlueskySession({ did })
}

export const writeStoredBlueskySession = (
  database: Database,
  did: string,
  session: StoredBlueskySession
) =>
  database.setBlueskySession({
    did,
    session: encrypt(JSON.stringify(session)),
    canEditPosts: storedSessionCanEditPosts(session)
  })

const createStateStore = (database: Database): NodeSavedStateStore => ({
  get: async (key) => {
    const value = await database.getBlueskyOAuthState({ key })
    if (!value) return undefined
    const state = JSON.parse(decrypt(value))
    // A sign-in the old full-access client started (absent is legacy) cannot
    // finish here: its code is bound to that client_id.
    return state.client === 'scoped' ? state : undefined
  },
  set: (key, state) =>
    database.setBlueskyOAuthState({
      key,
      // The client rides along, as it did beside the old full-access client;
      // the library ignores the extra field.
      state: encrypt(JSON.stringify({ ...state, client: 'scoped' })),
      expiresAt: Date.now() + STATE_TTL_MS
    }),
  del: (key) => database.deleteBlueskyOAuthState({ key })
})

export const createSessionStore = (
  database: Database
): NodeSavedSessionStore => ({
  get: async (did) => {
    const stored = await readStoredBlueskySession(database, did)
    // A session of the old full-access client is never refreshed or revoked
    // here: its client_id is gone.
    return stored?.type === 'oauth' &&
      blueskyOAuthClientKind(stored) === 'scoped'
      ? stored.session
      : undefined
  },
  set: async (did, session) => {
    // A refresh keeps what the link's sign-in recorded.
    const previous = await readStoredBlueskySession(database, did).catch(
      () => null
    )
    await writeStoredBlueskySession(database, did, {
      type: 'oauth',
      session,
      client: 'scoped',
      ...(previous?.type === 'oauth' && previous.moderationAskedAt
        ? { moderationAskedAt: previous.moderationAskedAt }
        : {})
    })
  },
  del: async (did) => {
    const stored = await readStoredBlueskySession(database, did)
    if (
      stored?.type === 'oauth' &&
      blueskyOAuthClientKind(stored) === 'scoped'
    ) {
      await database.deleteBlueskySession({ did })
    }
  }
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
      scope: BLUESKY_OAUTH_SCOPE,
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
