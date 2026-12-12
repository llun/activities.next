import { isSafeInternalPath } from '@/lib/utils/isSafeInternalPath'

/**
 * The sign-in address that brings the visitor back to `path` afterwards.
 * Anything that is not a safe internal path (or is the home page) gets the
 * plain sign-in page, which lands on Timeline.
 */
export const signInHref = (path: string | null | undefined): string =>
  isSafeInternalPath(path) && path !== '/'
    ? `/auth/signin?redirectBack=${encodeURIComponent(path)}`
    : '/auth/signin'
