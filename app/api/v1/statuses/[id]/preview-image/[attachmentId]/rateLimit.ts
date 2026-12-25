import { NextRequest } from 'next/server'

import {
  type WindowCounterResult,
  createLimiter,
  createWindowCounter
} from '@/lib/services/gallery/lookups/rateLimit'
import { getTrustedClientRateLimitKey } from '@/lib/utils/getTrustedClientIp'

export const PREVIEW_IMAGE_PER_IP_LIMIT = 60
export const PREVIEW_IMAGE_GLOBAL_LIMIT = 300
export const PREVIEW_IMAGE_WINDOW_MS = 60_000
const PREVIEW_IMAGE_MAX_IP_KEYS = 10_000

// shortcut: per-process fixed-window counters (matching remote-follow); a
// multi-instance deploy can move these to the `rateLimit` table or edge proxy.
const perIpCounter = createWindowCounter({
  limit: PREVIEW_IMAGE_PER_IP_LIMIT,
  windowMs: PREVIEW_IMAGE_WINDOW_MS,
  maxKeys: PREVIEW_IMAGE_MAX_IP_KEYS
})

const globalCounter = createWindowCounter({
  limit: PREVIEW_IMAGE_GLOBAL_LIMIT,
  windowMs: PREVIEW_IMAGE_WINDOW_MS,
  maxKeys: 1
})

export const checkPreviewImageClientLimit = (
  req: NextRequest
): WindowCounterResult | null => {
  const clientIpKey = getTrustedClientRateLimitKey(req)
  return clientIpKey ? perIpCounter.consume(clientIpKey) : null
}

// Counted only for a request that will read and encode an image, so junk
// addresses cannot use up everyone's allowance.
export const checkPreviewImageGlobalLimit = () => globalCounter.consume('all')

// A stored photo can take most of a second of CPU to decode, and holds its
// bytes while it waits: two at once, a short queue, and 429 past that.
export const PREVIEW_IMAGE_MAX_CONCURRENT = 2
export const PREVIEW_IMAGE_MAX_QUEUE = 20
export const runPreviewImageEncode = createLimiter({
  maxConcurrent: PREVIEW_IMAGE_MAX_CONCURRENT,
  minIntervalMs: 0,
  maxWaitMs: 10_000,
  maxQueue: PREVIEW_IMAGE_MAX_QUEUE
})

export const resetPreviewImageRateLimitsForTests = () => {
  perIpCounter.reset()
  globalCounter.reset()
}
