import { isValidIP } from '@better-auth/core/utils/ip'
import { createHash, timingSafeEqual } from 'node:crypto'

import { getPdsGatewaySecret } from '@/lib/config/blueskyPds'
import { type HeaderSource, getHeaderValue } from '@/lib/utils/getHeaderValue'

// Set by the PDS gateway only. Nothing outside this file reads them, so a
// client-sent copy influences no route but the PDS ones, and those only with
// the proof.
export const PDS_GATEWAY_PROOF_HEADER = 'x-activity-next-gateway'
export const PDS_GATEWAY_CLIENT_IP_HEADER = 'x-activity-next-client-ip'

const sha256 = (value: string): Buffer =>
  createHash('sha256').update(value).digest()

/**
 * Whether `X-Activity-Next-Gateway` carries the configured gateway secret.
 * Both sides are hashed first so the constant-time comparison never depends on
 * the length of what the client sent. False when no valid secret is set.
 */
export const hasValidPdsGatewayProof = (
  headers: HeaderSource,
  secret: string | null = getPdsGatewaySecret()
): boolean => {
  if (!secret) return false
  const proof = getHeaderValue(headers, PDS_GATEWAY_PROOF_HEADER)?.trim()
  if (!proof) return false
  return timingSafeEqual(sha256(proof), sha256(secret))
}

/**
 * The client address the gateway passed in `X-Activity-Next-Client-IP`, only
 * with a valid gateway proof and only when it is a single IPv4 or IPv6
 * literal; `undefined` otherwise.
 */
export const getPdsGatewayClientIp = (
  headers: HeaderSource
): string | undefined => {
  if (!hasValidPdsGatewayProof(headers)) return undefined
  const ip = getHeaderValue(headers, PDS_GATEWAY_CLIENT_IP_HEADER)?.trim()
  return ip && isValidIP(ip) ? ip : undefined
}
