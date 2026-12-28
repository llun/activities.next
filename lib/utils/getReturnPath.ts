import { isSafeInternalPath } from './isSafeInternalPath'
import { getHashtagPageName } from './text/mastodonHashtag'

const MAX_RETURN_PATH_LENGTH = 512
const MAX_TAG_LENGTH = 64
const ORIGIN = 'https://internal.invalid'

const USERNAME = '[a-z0-9_][a-z0-9_.-]{0,63}'
const DOMAIN =
  '(?=[^/]{1,253}(?:/|$))[a-z0-9-]+(?:\\.[a-z0-9-]+)*(?::\\d{1,5})?'
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
// A post's public id, or the hash of its address for one without.
const POST = `${UUID}|[0-9a-f]{64}`

// A profile and what a signed-out visitor can read under it, with or without the
// domain: a local post's own address (its `url`, what Copy link gives) has none. A species page and
// the old address of a remote post without a public id hold words or a whole
// address of somebody's choosing, so they are not among them.
const PROFILE_PAGE = new RegExp(
  `^/@${USERNAME}(?:@${DOMAIN})?(?:/(?:followers|following|${POST}|albums/${UUID}))?$`,
  'i'
)
// `generateShareToken`: 16 random bytes in base64url.
const SHARED_FITNESS_PAGE = /^\/u\/(?:routes|heatmaps)\/[\w-]{22}$/
const TAG_PAGE = /^\/tags\/([^/]+)$/

/**
 * The page a visitor was on when they chose to create an account, or undefined
 * when `value` (a `redirectBack` query or form value, so anybody's text) is not
 * one to send them to. It travels through the sign-up form, the confirmation
 * email and the confirm page, and each of them reads it through this.
 *
 * Anybody can sign up with somebody else's address, and this is in the email
 * that goes there. So it is only the address of a page that has a "Create
 * account" link and is made of names and ids: no query, nothing to write a
 * message in, and short once it is encoded.
 */
export const getReturnPath = (value: unknown): string | undefined => {
  const raw = Array.isArray(value) ? value[0] : value
  if (
    typeof raw !== 'string' ||
    raw.length > MAX_RETURN_PATH_LENGTH ||
    !isSafeInternalPath(raw)
  ) {
    return undefined
  }

  const { pathname } = new URL(raw, ORIGIN)
  const tag = getHashtagPageName(TAG_PAGE.exec(pathname)?.[1] ?? '')
  if (tag && tag.length > MAX_TAG_LENGTH) return undefined
  const path = tag
    ? `/tags/${encodeURIComponent(tag)}`
    : // A browser may give the `@` of a handle, or a port's colon, encoded.
      pathname.replace(/%40/g, '@').replace(/%3a/gi, ':')

  return path.length <= MAX_RETURN_PATH_LENGTH &&
    (tag || PROFILE_PAGE.test(path) || SHARED_FITNESS_PAGE.test(path))
    ? path
    : undefined
}
