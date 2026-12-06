import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'

/**
 * Spends a single-use `jti` (a DPoP proof's or a client assertion's), the same
 * way `consumePdsServiceAuthJti` spends a service-auth token's: one row in the
 * rate-limit store, so a replay is refused. `windowMs` covers the token's
 * validity.
 */
export const consumeOAuthJti = async (
  database: Database,
  { kind, jti, windowMs }: { kind: string; jti: string; windowMs: number }
): Promise<boolean> => {
  const result = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-oauth-jti:${kind}:${jti}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: 1,
    windowMs
  })
  return result.allowed
}
