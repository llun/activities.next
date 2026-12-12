export const parseAccountHandle = (value: string) => {
  const normalized = value.trim().replace(/^@/, '')
  const [username, domain, ...rest] = normalized.split('@')
  if (!username || !domain || rest.length > 0) return null
  return { username, domain: domain.toLowerCase() }
}

/**
 * Accepts a bare hostname only — no credentials, path, query or fragment — so
 * the domain that ends up in a URL cannot smuggle anything else in. Returns
 * the URL parser's normalized host (lowercased, punycoded, default port
 * dropped), or null.
 *
 * `requireDot` (default true) also rejects a single-label host, which the
 * remote-follow route applies because a bare `localhost` there is never a real
 * server. Callers that only need the structural guarantee pass false.
 */
export const parseBareDomain = (
  value: string,
  { requireDot = true }: { requireDot?: boolean } = {}
): string | null => {
  // Judged on the raw text as well as the parsed URL: the parser resolves
  // `host/path/..` to `/` and reads `https:8443` as host `https`, while the
  // policy reads that as a web URL. One trailing slash is fine (a pasted
  // `example.com/`).
  const bare = value.endsWith('/') ? value.slice(0, -1) : value
  if (/[\s/\\?#@%]/.test(bare) || /^https?:/i.test(bare)) return null
  try {
    const url = new URL(`https://${bare}`)
    if (
      // Again after IDNA mapping: a fullwidth or soft-hyphenated `https:`
      // passes the raw test but maps to the scheme-like `https`.
      /^https?:/i.test(url.host) ||
      url.hostname.includes('..') ||
      url.hostname.startsWith('.') ||
      // The policy strips a leading `*.` that the fetch keeps.
      url.hostname.includes('*') ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      (requireDot && !url.hostname.includes('.'))
    ) {
      return null
    }
    return url.host
  } catch {
    return null
  }
}

/**
 * Whether a handle IS the actor's current one, case-insensitively: the
 * username folds both sides, the domain folds both sides (a current handle
 * may have been stored before domains were normalized). A current handle and
 * a retired one can both resolve to the same actor; only the current one
 * answers true here, which is what decides whether a resolved URL needs
 * redirecting to the canonical profile path.
 */
export const isCurrentHandle = (
  actor: { username: string; domain: string },
  { username, domain }: { username: string; domain: string }
) =>
  actor.username.toLowerCase() === username.toLowerCase() &&
  actor.domain.toLowerCase() === domain.toLowerCase()

/**
 * Drops a case-insensitive `acct:` URI scheme prefix. WebFinger resources and
 * the `uri` other servers hand to `/authorize_interaction` both arrive in that
 * form, and `parseAccountHandle` splits on `@`, so `acct:user@domain` would
 * otherwise parse with `acct:user` as the username.
 */
export const stripAcctPrefix = (value: string) => {
  const trimmed = value.trim()
  return trimmed.toLowerCase().startsWith('acct:')
    ? trimmed.slice('acct:'.length)
    : trimmed
}

/**
 * Reads the account handle out of a profile page URL (`https://d/@user` or
 * `https://d/@user@other`), qualifying a bare `@user` with the URL's own host.
 * Returns null for any other URL shape, including status permalinks.
 */
export const parseProfileUrlAccountHandle = (value: string) => {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const match = /^\/@([^/]+)\/?$/.exec(url.pathname)
    if (!match) return null

    const profileHandle = decodeURIComponent(match[1])
    const handle = profileHandle.includes('@')
      ? `@${profileHandle.replace(/^@/, '')}`
      : `@${profileHandle}@${url.host}`
    return parseAccountHandle(handle)
  } catch {
    return null
  }
}

/**
 * Reads the account handle out of an ActivityPub actor URL (`https://d/users/user`).
 * Returns null for any other URL shape.
 */
export const parseActorUrlAccountHandle = (value: string) => {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const match = /^\/users\/([^/]+)\/?$/.exec(url.pathname)
    if (!match) return null

    const username = decodeURIComponent(match[1])
    return parseAccountHandle(`@${username}@${url.host}`)
  } catch {
    return null
  }
}

/**
 * Reads the account handle out of any supported account URL:
 * - ActivityPub actor URL: `https://d/users/user`
 * - Profile URL: `https://d/@user` or `https://d/@user@other`
 * Returns null for any other URL shape or non-URL value.
 */
export const parseAccountUrlHandle = (value: string) => {
  return (
    parseActorUrlAccountHandle(value) ?? parseProfileUrlAccountHandle(value)
  )
}

export const BLUESKY_BRIDGE_DOMAIN = 'bsky.brid.gy'

// A Bluesky handle is a DNS hostname: dot-separated labels whose last label
// (the TLD) starts with a letter, so Punycode TLDs such as `xn--p1ai` pass.
// One-letter TLDs (allowed by the spec, none exist) are rejected so a
// half-typed `alice.b` does not reach the bridge.
const BLUESKY_HANDLE_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/i
export const BLUESKY_DID_PATTERN = /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]+)$/i

/**
 * The Bluesky account a handle (`alice.bsky.social`, `@alice.bsky.social`) or
 * a `https://bsky.app/profile/<handle-or-did>` link names: the lowercased
 * handle, or the DID a link carries. Returns null for anything else.
 */
export const parseBlueskyActorQuery = (value: string): string | null => {
  const trimmed = value.trim()
  let candidate = trimmed.replace(/^@/, '')
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (url.hostname.toLowerCase() !== 'bsky.app') return null
    const match = /^\/profile\/([^/]+)\/?$/.exec(url.pathname)
    if (!match) return null
    candidate = decodeURIComponent(match[1])
    if (BLUESKY_DID_PATTERN.test(candidate)) return candidate
  } catch {
    // Not a URL: a bare handle.
  }
  return BLUESKY_HANDLE_PATTERN.test(candidate) ? candidate.toLowerCase() : null
}

/**
 * Maps a Bluesky handle or bsky.app profile link (see parseBlueskyActorQuery)
 * to the query that resolves its Bridgy Fed bridged ActivityPub actor: the
 * handle `alice.bsky.social@bsky.brid.gy`, or for a DID the actor id
 * `https://bsky.brid.gy/ap/<did>`. Returns null for anything else. Only
 * accounts that opted into the bridge resolve; others 404 at Bridgy Fed.
 */
export const parseBlueskyBridgeQuery = (value: string): string | null => {
  const actor = parseBlueskyActorQuery(value)
  if (!actor) return null
  return actor.startsWith('did:')
    ? `https://${BLUESKY_BRIDGE_DOMAIN}/ap/${actor}`
    : `${actor}@${BLUESKY_BRIDGE_DOMAIN}`
}

/**
 * The DID a Bridgy Fed Bluesky actor id (`https://bsky.brid.gy/ap/<did>`, see
 * parseBlueskyBridgeQuery) names, or null for any other id.
 */
export const bridgedBlueskyDidOf = (actorId: string): string | null => {
  const prefix = `https://${BLUESKY_BRIDGE_DOMAIN}/ap/`
  if (!actorId.startsWith(prefix)) return null
  const did = actorId.slice(prefix.length)
  return BLUESKY_DID_PATTERN.test(did) ? did : null
}
