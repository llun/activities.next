import type { NextRequest } from 'next/server'

import { getSignedSessionToken } from '@/lib/services/auth/getSignedSessionToken'
import { isSessionLive } from '@/lib/services/auth/liveSessions'
import {
  type WindowCounterResult,
  createWindowCounter
} from '@/lib/services/gallery/lookups/rateLimit'
import { getTrustedClientRateLimitKey } from '@/lib/utils/getTrustedClientIp'

export const SIGNED_OUT_PAGE_LIMIT = 60
export const SIGNED_OUT_PAGE_WINDOW_MS = 60_000
export const SIGNED_OUT_PAGE_BLOCK_MS = 10 * 60_000

// shortcut: per process, so a scrape spread over N instances gets N allowances;
// move it to the `rateLimit` table if that stops being enough.
const counter = createWindowCounter({
  limit: SIGNED_OUT_PAGE_LIMIT,
  windowMs: SIGNED_OUT_PAGE_WINDOW_MS,
  blockMs: SIGNED_OUT_PAGE_BLOCK_MS,
  maxKeys: 10_000,
  // A flood of fresh addresses must not push a blocked one out.
  protectCountsFrom: SIGNED_OUT_PAGE_LIMIT,
  refuseWhenAllProtected: false
})

// What a blocked address may still open with a signed session cookie this
// process cannot vouch for: one allowance in 10 minutes, because anyone can get
// hold of such a cookie (see getSignedSessionToken).
const unconfirmedCounter = createWindowCounter({
  limit: SIGNED_OUT_PAGE_LIMIT,
  windowMs: SIGNED_OUT_PAGE_BLOCK_MS,
  maxKeys: 10_000,
  protectCountsFrom: SIGNED_OUT_PAGE_LIMIT,
  refuseWhenAllProtected: false
})

const PUBLIC_PAGE_SECTIONS = new Set(['explore', 'tags', 'u', 'embed'])

const decodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * The pages anyone can open signed out that read the database: the home page,
 * explore, tags, shared routes and heatmaps, embeds, and everything under a
 * handle. Split before decoding, as the router does, so an encoded `/` cannot
 * move a page out of its section. A handle is told by any `@` in its segment:
 * the profile pages ignore what comes before the first one.
 */
export const isPublicPagePath = (pathname: string): boolean => {
  const segments = pathname.split('/').filter(Boolean).map(decodeSegment)
  const [section] = segments
  // One look at a heatmap embed asks for dozens of these.
  if (
    section === 'embed' &&
    segments[1] === 'heatmap' &&
    segments.length === 4 &&
    (segments[3] === 'tiles' || segments[3] === 'image')
  ) {
    return false
  }
  return (
    section === undefined ||
    section.includes('@') ||
    PUBLIC_PAGE_SECTIONS.has(section)
  )
}

const getClientKey = (request: NextRequest): string | undefined => {
  try {
    return getTrustedClientRateLimitKey(request)
  } catch {
    // An invalid ACTIVITIES_TRUST_PROXY_IP_HEADER already fails sign-in with
    // its own message; it must not take every public page down as well.
    return undefined
  }
}

/**
 * Counts one public page for the visitor's address unless they are signed in.
 * Without a trusted client address nothing is counted, rather than putting
 * everyone in one bucket.
 */
export const checkSignedOutPageLimit = async (
  request: NextRequest
): Promise<WindowCounterResult> => {
  if (!isPublicPagePath(request.nextUrl.pathname)) return { allowed: true }
  const key = getClientKey(request)
  if (!key) return { allowed: true }
  const token = await getSignedSessionToken(request)
  if (token && isSessionLive(token)) return { allowed: true }
  const result = counter.consume(key)
  // Signed, but not confirmed in this process: after a restart, on another
  // instance, or a session that has ended. Someone signed in at a blocked
  // address still reaches a page that confirms it. Once that is used up too,
  // the wait is the block's own.
  return !result.allowed && token && unconfirmedCounter.consume(key).allowed
    ? { allowed: true }
    : result
}

export const resetSignedOutPageLimitForTests = () => {
  counter.reset()
  unconfirmedCounter.reset()
}
