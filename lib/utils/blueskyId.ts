// Bluesky accounts and posts are stored under https://bsky.app/profile/... ids.
// They are not ActivityPub objects: never fetch, sign for or deliver to them.
export const BLUESKY_DOMAIN = 'bsky.app'
export const BLUESKY_PROFILE_PREFIX = `https://${BLUESKY_DOMAIN}/profile/`

export const isBlueskyId = (id: string | null | undefined): boolean => {
  if (!id) return false
  try {
    const url = new URL(id)
    return (
      url.protocol === 'https:' &&
      url.host === BLUESKY_DOMAIN &&
      url.pathname.startsWith('/profile/')
    )
  } catch {
    return false
  }
}

// "This server hosts this fediverse profile", for an actor that came from an
// id, a handle or a status author. An account-backed row is not necessarily
// local: a hosted Bluesky identity's actor row carries its owner's accountId
// but is a Bluesky actor, never an ActivityPub profile of this server. Does not
// rely on `privateKey` having been selected. The session actor is always a
// local profile, so its own `actor.account` checks do not need this.
export const isLocalAccountActor = <
  T extends { id: string; account?: unknown }
>(
  actor: T | null | undefined
): actor is T & { account: NonNullable<T['account']> } =>
  Boolean(actor?.account) && !isBlueskyId(actor?.id)
