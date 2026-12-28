import { isSafeInternalPath } from '@/lib/utils/isSafeInternalPath'

/**
 * `page` (an auth page of this site) with `path` as the place to come back to.
 * Anything that is not a safe internal path, or is the home page, is left out.
 */
export const withRedirectBack = (
  page: string,
  path: string | null | undefined
): string =>
  isSafeInternalPath(path) && path !== '/'
    ? `${page}${page.includes('?') ? '&' : '?'}redirectBack=${encodeURIComponent(path)}`
    : page

/**
 * The sign-in address that brings the visitor back to `path` afterwards.
 * Anything that is not a safe internal path (or is the home page) gets the
 * plain sign-in page, which lands on Timeline.
 */
export const signInHref = (path: string | null | undefined): string =>
  withRedirectBack('/auth/signin', path)

/**
 * The sign-up address that brings the visitor back to `path` once the account
 * is confirmed and signed in (see `getReturnPath`).
 */
export const signUpHref = (path: string | null | undefined): string =>
  withRedirectBack('/auth/signup', path)
