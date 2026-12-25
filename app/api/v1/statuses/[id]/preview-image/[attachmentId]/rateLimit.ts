import { NextRequest } from 'next/server'

import {
  type WindowCounterResult,
  createWindowCounter
} from '@/lib/services/gallery/lookups/rateLimit'
import { getTrustedClientRateLimitKey } from '@/lib/utils/getTrustedClientIp'

export const PREVIEW_IMAGE_PER_IP_LIMIT = 60
export const PREVIEW_IMAGE_GLOBAL_LIMIT = 600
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

export const checkPreviewImageRateLimit = (
  req: NextRequest
): WindowCounterResult => {
  const clientIpKey = getTrustedClientRateLimitKey(req)
  if (clientIpKey) {
    const ipResult = perIpCounter.consume(clientIpKey)
    if (!ipResult.allowed) return ipResult
  }
  return globalCounter.consume('global')
}

export const resetPreviewImageRateLimitsForTests = () => {
  perIpCounter.reset()
  globalCounter.reset()
}
