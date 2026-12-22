import { createHash } from 'node:crypto'

import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'

/**
 * Spends a single-use `jti` (a DPoP proof's, a client assertion's or another
 * server's service token's), the same way `consumePdsServiceAuthJti` spends a service-auth token's: one row in the
 * rate-limit store, so a replay is refused. `windowMs` covers the token's
 * validity. The stored key is the SHA-256 of `<kind>:<scope>:<jti>`: a long
 * `jti` cannot overflow the unique index, and the same `jti` under two scopes
 * (a DPoP key's thumbprint, a client id, an issuer) does not collide.
 */
export const consumeOAuthJti = async (
  database: Database,
  {
    kind,
    scope,
    jti,
    windowMs
  }: { kind: string; scope: string; jti: string; windowMs: number }
): Promise<boolean> => {
  const digest = createHash('sha256')
    .update(`${kind}:${scope}:${jti}`)
    .digest('base64url')
  const result = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-oauth-jti:${kind}:${digest}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: 1,
    windowMs
  })
  return result.allowed
}
