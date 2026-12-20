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

const PUBLIC_PAGE_SECTIONS = new Set(['explore', 'tags', 'u', 'embed'])

/**
 * The pages anyone can open signed out that read the database: the home page,
 * explore, tags, shared routes and heatmaps, embeds, and everything under a
 * handle. Compared decoded, as the router does, and a handle by the `@` inside
 * it, because the profile pages accept one without the leading `@` too.
 */
export const isPublicPagePath = (pathname: string): boolean => {
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // Keep the raw form.
  }
  const segments = decoded.split('/').filter(Boolean)
  const [section] = segments
  // `/embed/heatmap/<token>/tiles` and `/image`: one look at a map asks for
  // dozens of them.
  if (section === 'embed' && segments[1] === 'heatmap' && segments.length > 3) {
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
 * Counts one public page for the visitor's address unless they are signed in. Without a trusted
 * client address nothing is counted, rather than putting everyone in one
 * bucket.
 */
export const checkSignedOutPageLimit = async (
  request: NextRequest
): Promise<WindowCounterResult> => {
  if (!isPublicPagePath(request.nextUrl.pathname)) return { allowed: true }
  const key = getClientKey(request)
  if (!key) return { allowed: true }
  const token = await getSignedSessionToken(request)
  if (!token) return counter.consume(key)
  if (isSessionLive(token)) return { allowed: true }
  // Signed, but no page has confirmed the session in this process yet. Counted
  // apart from the address's signed-out pages, so someone who signs in at a
  // blocked address gets through to the page that confirms it.
  return counter.consume(`unconfirmed:${key}`)
}

export const resetSignedOutPageLimitForTests = () => counter.reset()
