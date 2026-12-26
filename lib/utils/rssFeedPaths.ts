// proxy.ts (Edge runtime) imports this, so nothing Node-only may come with it.
import { getHashtagPageName } from '@/lib/utils/text/mastodonHashtag'

// The public RSS addresses, Mastodon's own spellings: a local profile at
// `/@<username>.rss` (and `/users/<username>.rss`), its fitness activities at
// `/@<username>/fitness.rss` beside the profile's Fitness tab, and a hashtag at
// `/tags/<tag>.rss`. The proxy rewrites each onto its route handler under
// `/api/rss/`; the pages link them through the builders below.

export const RSS_CONTENT_TYPE = 'application/rss+xml; charset=utf-8'

// The permissive historical username class the proxy's ActivityPub rewrites
// use (legacy usernames may start with `.` or `-`). The dot segments `.` and
// `..` are refused: `/api/rss/users/.` would collapse onto `/api/rss/users`.
const USERNAME = '[a-zA-Z0-9._-]+'

const PROFILE_FEED = new RegExp(`^/(?:@|users/)(?<username>${USERNAME})\\.rss$`)
const FITNESS_FEED = new RegExp(`^/@(?<username>${USERNAME})/fitness\\.rss$`)
const TAG_FEED = /^\/tags\/(?<tag>[^/]+)\.rss$/

const isDotSegment = (value: string) => value === '.' || value === '..'

export interface RssFeedRewrite {
  /** The route handler under `/api/rss/` that serves the feed. */
  path: string
  /**
   * Whether the address is also a valid actor address: a local username may
   * contain dots, so `/users/river.rss` and `/@river.rss` are the canonical
   * id and handle of a legacy actor named `river.rss` as much as the feed of
   * `river`. Only the profile feed collides; a fitness feed's `fitness.rss`
   * is no status id and a tag name has no dot.
   */
  collidesWithActor: boolean
}

/** The route handler a public feed address is served by, or null. */
export const getRssFeedRewrite = (pathname: string): RssFeedRewrite | null => {
  const fitness = pathname.match(FITNESS_FEED)?.groups?.username
  if (fitness && !isDotSegment(fitness)) {
    return {
      path: `/api/rss/users/${fitness}/fitness`,
      collidesWithActor: false
    }
  }
  const profile = pathname.match(PROFILE_FEED)?.groups?.username
  if (profile && !isDotSegment(profile)) {
    return { path: `/api/rss/users/${profile}`, collidesWithActor: true }
  }
  // The pathname is still percent-encoded. A name the tag page does not render
  // is a 404 there, so it is not a feed either and the path is left alone.
  const encodedTag = pathname.match(TAG_FEED)?.groups?.tag
  const tag = encodedTag ? getHashtagPageName(encodedTag) : null
  if (tag) {
    return {
      path: `/api/rss/tags/${encodeURIComponent(tag)}`,
      collidesWithActor: false
    }
  }
  return null
}

export const getProfileRssPath = (username: string) =>
  `/@${encodeURIComponent(username)}.rss`

export const getProfileFitnessRssPath = (username: string) =>
  `/@${encodeURIComponent(username)}/fitness.rss`

export const getTagRssPath = (tag: string) =>
  `/tags/${encodeURIComponent(tag)}.rss`
