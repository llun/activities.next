// The Bluesky sign-in screen's plain-words list of what an app asks for.
// Client-safe: the page and its tests import it.

/** An OAuth `scope` string as its space-separated values. */
export const splitOAuthScopes = (value: string | null | undefined): string[] =>
  (value ?? '').split(' ').filter(Boolean)

/** Whether an approval's `scope` string holds every one of `wanted`. */
export const oauthScopesCover = (
  held: string | null | undefined,
  wanted: string[]
): boolean => {
  const approved = new Set(splitOAuthScopes(held))
  return wanted.every((value) => approved.has(value))
}

export interface BlueskyOAuthScopeSummary {
  /** What the app will be able to do, one line each. */
  can: string[]
  /** The one line on what it can't. */
  cannot: string
}

/**
 * Describes the transition scopes the server accepts (`atproto`,
 * `transition:generic`, `transition:chat.bsky`, `transition:email`). Account
 * settings never go through OAuth, so the line on what it can't always names
 * them.
 */
export const describeBlueskyOAuthScopes = (
  scopes: string[]
): BlueskyOAuthScopeSummary => {
  const generic = scopes.includes('transition:generic')
  // Chat only works on top of generic access (the server checks both).
  const chat = generic && scopes.includes('transition:chat.bsky')
  const email = scopes.includes('transition:email')

  const can = generic
    ? [
        'Post, reply, like, repost and follow as you',
        'Change your profile, lists, blocks and other Bluesky records',
        'Upload images and video',
        'Read your timeline, notifications and Bluesky settings'
      ]
    : ['Know which Bluesky account is yours']
  if (chat) can.push('Read and send your direct messages')
  if (email) can.push('See your email address')

  const cannot = generic
    ? chat
      ? "It can't change your email or password, or move or delete your account."
      : "It can't read or send direct messages, change your email or password, or move or delete your account."
    : "It can't post or change anything, read your timeline or messages, or change your account."
  return { can, cannot }
}
