import { isSafeInternalPath } from './isSafeInternalPath'

const MAX_RETURN_PATH_LENGTH = 512
const ORIGIN = 'https://internal.invalid'

// Pages that would bounce the person around sign-in, or are no page at all.
// `/oauth` is left out too: an app's request belongs to the browser it was
// started in, not to an email.
const NOT_A_DESTINATION = /^\/(api|auth|oauth|_next|\.well-known)(\/|$)/i

// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f\\]/
const PARENT_SEGMENT = /(^|\/)\.\.(\/|$)/

/**
 * The page a visitor was on when they chose to create an account, or undefined
 * when `value` (a `redirectBack` query or form value, so anybody's text) is not
 * one to send them to. It travels through the sign-up form, the confirmation
 * email and the confirm page, and each of them reads it through this.
 *
 * Stricter than `isSafeInternalPath`, which the sign-in page checks it with
 * again: the path as the browser resolves it (`/a/../auth`) and as the router
 * decodes it (`/%61uth`) must hold too, Home is no destination, and it is short
 * enough to print in an email.
 */
export const getReturnPath = (value: unknown): string | undefined => {
  const raw = Array.isArray(value) ? value[0] : value
  if (
    typeof raw !== 'string' ||
    raw.length > MAX_RETURN_PATH_LENGTH ||
    UNSAFE_CHARACTERS.test(raw) ||
    !isSafeInternalPath(raw)
  ) {
    return undefined
  }

  const url = new URL(raw, ORIGIN)
  let pathname: string
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    return undefined
  }
  if (
    pathname === '/' ||
    pathname.startsWith('//') ||
    UNSAFE_CHARACTERS.test(pathname) ||
    PARENT_SEGMENT.test(pathname) ||
    NOT_A_DESTINATION.test(pathname)
  ) {
    return undefined
  }
  return `${url.pathname}${url.search}${url.hash}`
}
